//! Message search: a full-text index with typo tolerance, prefix matching and
//! accent folding, ranked the way Meilisearch does (matched words, then typos,
//! then word proximity, then recency).
//!
//! The index itself lives in memory. What survives a restart is an append-only
//! log of messages, every block of it sealed (encrypted) by the caller's
//! `Codec`, so nothing readable is ever written to disk. On start the log is
//! replayed into the in-memory index.

use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use tantivy::{
    DocAddress, Index, IndexReader, IndexWriter, Order, ReloadPolicy, Term,
    collector::TopDocs,
    doc,
    query::{BooleanQuery, FuzzyTermQuery, Occur, Query, TermQuery},
    schema::{
        FAST, Field, INDEXED, IndexRecordOption, STORED, STRING, Schema, TextFieldIndexing,
        TextOptions, Value,
    },
    tokenizer::{AsciiFoldingFilter, LowerCaser, RemoveLongFilter, SimpleTokenizer, TextAnalyzer},
};

const TOKENIZER: &str = "hearth";
/// Messages pulled from the index before ranking.
const CANDIDATES: usize = 600;
/// Writer memory budget (tantivy's minimum is 15 MB across its threads).
const WRITER_BUDGET: usize = 15_000_000;
/// Flush the log after this many pending changes.
const FLUSH_EVERY: usize = 200;

/// A message to index. `event_id` is the id of the original event: an edit
/// replaces the document under the same id.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Doc {
    pub event_id: String,
    pub room_id: String,
    pub sender: String,
    /// Milliseconds since the Unix epoch.
    pub ts: u64,
    pub body: String,
}

#[derive(Serialize, Deserialize)]
enum Op {
    Put(Doc),
    Remove(String),
}

/// How a block of the log is encrypted. A plain function pair so tests can use
/// stand-ins and the app can use the credential-store key.
#[derive(Clone, Copy)]
pub struct Codec {
    pub seal: fn(&[u8]) -> Result<Vec<u8>>,
    pub open: fn(&[u8]) -> Result<Vec<u8>>,
}

/// A search result: the message and where the query matched in `body`
/// (UTF-16 offsets, as JavaScript counts them).
#[derive(Serialize, Clone, Debug)]
pub struct Hit {
    pub event_id: String,
    pub room_id: String,
    pub sender: String,
    pub ts: u64,
    pub body: String,
    pub highlights: Vec<(usize, usize)>,
}

struct Fields {
    event_id: Field,
    room_id: Field,
    sender: Field,
    ts: Field,
    body: Field,
}

pub struct Engine {
    reader: IndexReader,
    writer: IndexWriter,
    fields: Fields,
    analyzer: TextAnalyzer,
    log: Option<PathBuf>,
    codec: Codec,
    pending: Vec<Op>,
    /// Documents currently in the index, for compaction decisions.
    live: usize,
    /// Operations written to the log.
    logged: usize,
}

fn analyzer() -> TextAnalyzer {
    TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(40))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter)
        .build()
}

impl Engine {
    /// An engine whose log is `log` (created on first write). `None` keeps
    /// everything in memory only.
    pub fn open(log: Option<&Path>, codec: Codec) -> Result<Self> {
        let mut builder = Schema::builder();
        let text = TextOptions::default()
            .set_indexing_options(
                TextFieldIndexing::default()
                    .set_tokenizer(TOKENIZER)
                    .set_index_option(IndexRecordOption::WithFreqs),
            )
            .set_stored();
        let fields = Fields {
            event_id: builder.add_text_field("event_id", STRING | STORED),
            room_id: builder.add_text_field("room_id", STRING | STORED),
            sender: builder.add_text_field("sender", STORED),
            ts: builder.add_u64_field("ts", INDEXED | FAST | STORED),
            body: builder.add_text_field("body", text),
        };
        let index = Index::create_in_ram(builder.build());
        index.tokenizers().register(TOKENIZER, analyzer());
        let writer = index.writer_with_num_threads(1, WRITER_BUDGET)?;
        let reader = index
            .reader_builder()
            .reload_policy(ReloadPolicy::Manual)
            .try_into()?;
        let mut engine = Self {
            reader,
            writer,
            fields,
            analyzer: analyzer(),
            log: log.map(Path::to_path_buf),
            codec,
            pending: Vec::new(),
            live: 0,
            logged: 0,
        };
        engine.replay()?;
        Ok(engine)
    }

    /// Load the log. A block that can't be decrypted or read ends the replay
    /// (a torn last write, or a changed key): what was read stays.
    fn replay(&mut self) -> Result<()> {
        let Some(path) = self.log.clone().filter(|p| p.exists()) else {
            return Ok(());
        };
        let mut bytes = Vec::new();
        File::open(&path)?.read_to_end(&mut bytes)?;
        let mut rest = bytes.as_slice();
        let mut ops: Vec<Op> = Vec::new();
        while rest.len() >= 4 {
            let len = u32::from_le_bytes(rest[..4].try_into()?) as usize;
            let Some(block) = rest.get(4..4 + len) else {
                break;
            };
            let Ok(plain) = (self.codec.open)(block) else {
                break;
            };
            let Ok(block_ops) = serde_json::from_slice::<Vec<Op>>(&plain) else {
                break;
            };
            self.logged += block_ops.len();
            ops.extend(block_ops);
            rest = &rest[4 + len..];
        }
        for op in ops {
            self.apply(op);
        }
        self.commit()?;
        // Mostly dead weight in the log (edits, deletions): rewrite it.
        if self.logged > 1000 && self.logged > self.live * 2 {
            self.compact()?;
        }
        Ok(())
    }

    fn apply(&mut self, op: Op) {
        match op {
            Op::Put(d) => {
                self.writer
                    .delete_term(Term::from_field_text(self.fields.event_id, &d.event_id));
                let _ = self.writer.add_document(doc!(
                    self.fields.event_id => d.event_id,
                    self.fields.room_id => d.room_id,
                    self.fields.sender => d.sender,
                    self.fields.ts => d.ts,
                    self.fields.body => d.body,
                ));
                self.live += 1;
            }
            Op::Remove(id) => {
                self.writer
                    .delete_term(Term::from_field_text(self.fields.event_id, &id));
                self.live = self.live.saturating_sub(1);
            }
        }
    }

    fn commit(&mut self) -> Result<()> {
        self.writer.commit()?;
        self.reader.reload()?;
        Ok(())
    }

    /// Index a message (or replace it, if its id is known). Empty bodies are ignored.
    pub fn put(&mut self, doc: Doc) -> Result<()> {
        if doc.body.trim().is_empty() {
            return Ok(());
        }
        self.record(Op::Put(doc))
    }

    pub fn remove(&mut self, event_id: &str) -> Result<()> {
        self.record(Op::Remove(event_id.to_owned()))
    }

    fn record(&mut self, op: Op) -> Result<()> {
        self.apply(match &op {
            Op::Put(d) => Op::Put(d.clone()),
            Op::Remove(id) => Op::Remove(id.clone()),
        });
        self.pending.push(op);
        if self.pending.len() >= FLUSH_EVERY {
            self.flush()?;
        }
        Ok(())
    }

    /// Make pending changes searchable and write them to the log.
    pub fn flush(&mut self) -> Result<()> {
        if self.pending.is_empty() {
            return Ok(());
        }
        self.commit()?;
        let ops = std::mem::take(&mut self.pending);
        if let Some(path) = &self.log {
            let sealed = (self.codec.seal)(&serde_json::to_vec(&ops)?)?;
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir)?;
            }
            let mut file = OpenOptions::new().create(true).append(true).open(path)?;
            file.write_all(&u32::try_from(sealed.len())?.to_le_bytes())?;
            file.write_all(&sealed)?;
        }
        self.logged += ops.len();
        Ok(())
    }

    /// Rewrite the log with just the live documents.
    fn compact(&mut self) -> Result<()> {
        let Some(path) = self.log.clone() else {
            return Ok(());
        };
        let searcher = self.reader.searcher();
        let mut docs = Vec::new();
        for segment in searcher.segment_readers() {
            let store = segment.get_store_reader(8)?;
            for id in segment.doc_ids_alive() {
                let d: tantivy::TantivyDocument = store.get(id)?;
                docs.push(Op::Put(self.read_doc(&d)));
            }
        }
        let tmp = path.with_extension("tmp");
        let mut out = File::create(&tmp)?;
        for chunk in docs.chunks(FLUSH_EVERY) {
            let sealed = (self.codec.seal)(&serde_json::to_vec(chunk)?)?;
            out.write_all(&u32::try_from(sealed.len())?.to_le_bytes())?;
            out.write_all(&sealed)?;
        }
        out.sync_all()?;
        drop(out);
        fs::rename(&tmp, &path)?;
        self.logged = docs.len();
        Ok(())
    }

    fn read_doc(&self, d: &tantivy::TantivyDocument) -> Doc {
        let text = |f: Field| {
            d.get_first(f)
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_owned()
        };
        Doc {
            event_id: text(self.fields.event_id),
            room_id: text(self.fields.room_id),
            sender: text(self.fields.sender),
            ts: d
                .get_first(self.fields.ts)
                .and_then(|v| v.as_u64())
                .unwrap_or(0),
            body: text(self.fields.body),
        }
    }

    /// Whether a message is already indexed (as of the last flush).
    pub fn contains(&self, event_id: &str) -> bool {
        let term = Term::from_field_text(self.fields.event_id, event_id);
        let query = TermQuery::new(term, IndexRecordOption::Basic);
        self.reader
            .searcher()
            .search(&query, &tantivy::collector::Count)
            .is_ok_and(|n| n > 0)
    }

    /// Messages indexed so far (counting the ones not yet flushed).
    pub fn len(&self) -> usize {
        self.live
    }

    fn tokens(&self, text: &str) -> Vec<Token> {
        let mut analyzer = self.analyzer.clone();
        let mut stream = analyzer.token_stream(text);
        let mut out = Vec::new();
        while stream.advance() {
            let t = stream.token();
            out.push(Token {
                text: t.text.clone(),
                from: t.offset_from,
                to: t.offset_to,
            });
        }
        out
    }

    /// Search `query` (in `room_id` only, if given), best matches first.
    pub fn search(&self, query: &str, room_id: Option<&str>, limit: usize) -> Result<Vec<Hit>> {
        let words = self.tokens(query);
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let searcher = self.reader.searcher();
        let last = words.len() - 1;
        let clauses = |occur: Occur| -> Vec<(Occur, Box<dyn Query>)> {
            words
                .iter()
                .enumerate()
                .map(|(i, w)| {
                    let term = Term::from_field_text(self.fields.body, &w.text);
                    let typos = allowed_typos(&w.text);
                    let q: Box<dyn Query> = if i == last {
                        Box::new(FuzzyTermQuery::new_prefix(term, typos, true))
                    } else {
                        Box::new(FuzzyTermQuery::new(term, typos, true))
                    };
                    (occur, q)
                })
                .collect()
        };
        let candidates = |occur: Occur| -> Result<Vec<DocAddress>> {
            let mut all = clauses(occur);
            if occur == Occur::Should {
                // At least one word must match.
                all = vec![(Occur::Must, Box::new(BooleanQuery::new(all)))];
            }
            if let Some(room) = room_id {
                all.push((
                    Occur::Must,
                    Box::new(TermQuery::new(
                        Term::from_field_text(self.fields.room_id, room),
                        IndexRecordOption::Basic,
                    )),
                ));
            }
            let top = TopDocs::with_limit(CANDIDATES).order_by_fast_field::<u64>("ts", Order::Desc);
            Ok(searcher
                .search(&BooleanQuery::new(all), &top)?
                .into_iter()
                .map(|(_, addr)| addr)
                .collect())
        };
        // Every word first; if nothing has them all, any of them.
        let mut found = candidates(Occur::Must)?;
        if found.is_empty() && words.len() > 1 {
            found = candidates(Occur::Should)?;
        }

        let mut ranked: Vec<(Rank, Hit)> = Vec::new();
        for addr in found {
            let d: tantivy::TantivyDocument = searcher.doc(addr)?;
            let doc = self.read_doc(&d);
            let body_tokens = self.tokens(&doc.body);
            if let Some((rank, spans)) = score(&words, &body_tokens, doc.ts) {
                let highlights = spans
                    .into_iter()
                    .map(|(a, b)| (utf16_len(&doc.body[..a]), utf16_len(&doc.body[..b])))
                    .collect();
                ranked.push((
                    rank,
                    Hit {
                        event_id: doc.event_id,
                        room_id: doc.room_id,
                        sender: doc.sender,
                        ts: doc.ts,
                        body: doc.body,
                        highlights,
                    },
                ));
            }
        }
        ranked.sort_by(|a, b| a.0.cmp(&b.0));
        Ok(ranked.into_iter().take(limit).map(|(_, h)| h).collect())
    }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

struct Token {
    text: String,
    /// Byte offsets in the analyzed text.
    from: usize,
    to: usize,
}

/// Typos allowed in a word of this many characters (Meilisearch's defaults).
fn allowed_typos(word: &str) -> u8 {
    match word.chars().count() {
        0..=4 => 0,
        5..=8 => 1,
        _ => 2,
    }
}

/// Sort key: smaller is better.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Rank {
    /// Query words missing from the message.
    missing: usize,
    /// Typos (a prefix match counts as half a typo, so exact words win).
    typo_cost: usize,
    /// How far apart the matched words are, and out of order.
    proximity: usize,
    /// Newest first.
    newest: std::cmp::Reverse<u64>,
}

/// Damerau-Levenshtein (adjacent swaps count once).
fn distance(a: &[char], b: &[char]) -> usize {
    let (n, m) = (a.len(), b.len());
    let mut d = vec![vec![0usize; m + 1]; n + 1];
    for (i, row) in d.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in d[0].iter_mut().enumerate() {
        *cell = j;
    }
    for i in 1..=n {
        for j in 1..=m {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            d[i][j] = (d[i - 1][j] + 1)
                .min(d[i][j - 1] + 1)
                .min(d[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                d[i][j] = d[i][j].min(d[i - 2][j - 2] + 1);
            }
        }
    }
    d[n][m]
}

/// The cost of `word` matching `candidate` (in half-typos), if it does.
fn match_cost(word: &str, candidate: &str, is_last: bool) -> Option<usize> {
    if word == candidate {
        return Some(0);
    }
    let max = usize::from(allowed_typos(word));
    let w: Vec<char> = word.chars().collect();
    let c: Vec<char> = candidate.chars().collect();
    let mut best: Option<usize> = None;
    let full = distance(&w, &c);
    if full <= max {
        best = Some(full * 2);
    }
    if is_last && c.len() >= w.len() {
        // The word being typed: compare with the start of the candidate.
        let typos = distance(&w, &c[..w.len()]);
        if typos <= max {
            best = Some(best.map_or(typos * 2 + 1, |b| b.min(typos * 2 + 1)));
        }
    }
    best
}

/// Rank a message for the query words, with the byte spans to highlight.
fn score(words: &[Token], body: &[Token], ts: u64) -> Option<(Rank, Vec<(usize, usize)>)> {
    let last = words.len() - 1;
    let mut typo_cost = 0;
    let mut missing = 0;
    let mut spans = Vec::new();
    let mut positions: Vec<usize> = Vec::new();
    for (i, w) in words.iter().enumerate() {
        let best = body
            .iter()
            .enumerate()
            .filter_map(|(pos, t)| match_cost(&w.text, &t.text, i == last).map(|c| (c, pos, t)))
            .min_by_key(|(c, pos, _)| (*c, *pos));
        match best {
            Some((cost, pos, t)) => {
                typo_cost += cost;
                spans.push((t.from, t.to));
                positions.push(pos);
            }
            None => missing += 1,
        }
    }
    if positions.is_empty() {
        return None;
    }
    let proximity = positions
        .windows(2)
        .map(|p| {
            if p[1] > p[0] {
                p[1] - p[0] - 1
            } else {
                p[0] - p[1] + 1
            }
        })
        .sum();
    spans.sort_unstable();
    spans.dedup();
    Some((
        Rank {
            missing,
            typo_cost,
            proximity,
            newest: std::cmp::Reverse(ts),
        },
        spans,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    // A stand-in cipher: reversed bytes. Enough to prove nothing readable is
    // written and that the log round-trips.
    fn seal(plain: &[u8]) -> Result<Vec<u8>> {
        Ok(plain.iter().rev().map(|b| b ^ 0x5a).collect())
    }
    fn open(sealed: &[u8]) -> Result<Vec<u8>> {
        Ok(sealed.iter().map(|b| b ^ 0x5a).rev().collect())
    }
    const CODEC: Codec = Codec { seal, open };

    fn doc(id: &str, room: &str, ts: u64, body: &str) -> Doc {
        Doc {
            event_id: id.into(),
            room_id: room.into(),
            sender: "@a:x".into(),
            ts,
            body: body.into(),
        }
    }

    fn engine() -> Engine {
        let mut e = Engine::open(None, CODEC).unwrap();
        for d in [
            doc("1", "!r", 1, "Let's meet at the restaurant tomorrow"),
            doc("2", "!r", 2, "The meeting is moved to Friday"),
            doc("3", "!r", 3, "Café menu: crème brûlée"),
            doc("4", "!r", 4, "Deploying the new build now"),
            doc("5", "!s", 5, "restaurants nearby?"),
        ] {
            e.put(d).unwrap();
        }
        e.flush().unwrap();
        e
    }

    fn ids(e: &Engine, q: &str, room: Option<&str>) -> Vec<String> {
        e.search(q, room, 20)
            .unwrap()
            .into_iter()
            .map(|h| h.event_id)
            .collect()
    }

    #[test]
    fn finds_exact_words_ignoring_case() {
        assert_eq!(ids(&engine(), "RESTAURANT", Some("!r")), ["1"]);
    }

    #[test]
    fn tolerates_typos() {
        assert_eq!(ids(&engine(), "resturant", Some("!r")), ["1"]);
        assert_eq!(ids(&engine(), "frday", None), ["2"]);
    }

    #[test]
    fn matches_the_word_being_typed() {
        assert_eq!(ids(&engine(), "restau", Some("!r")), ["1"]);
        assert_eq!(ids(&engine(), "deplo", None), ["4"]);
    }

    #[test]
    fn folds_accents_both_ways() {
        assert_eq!(ids(&engine(), "cafe creme", None), ["3"]);
        assert_eq!(ids(&engine(), "café", None), ["3"]);
    }

    #[test]
    fn plural_and_singular_find_each_other() {
        let all = ids(&engine(), "restaurants", None);
        assert!(all.contains(&"1".to_owned()) && all.contains(&"5".to_owned()));
    }

    #[test]
    fn exact_beats_typo_and_all_words_beat_some() {
        let e = engine();
        // "meet" exactly in 1, a typo-free prefix of "meeting" in 2.
        assert_eq!(ids(&e, "meet", None)[0], "1");
        // Both words only in message 2.
        assert_eq!(ids(&e, "moved friday", None)[0], "2");
        // No message has both: partial matches still show, best first.
        assert!(!ids(&e, "friday restaurant", None).is_empty());
    }

    #[test]
    fn room_filter_limits_results() {
        assert_eq!(ids(&engine(), "restaurants", Some("!s")), ["5"]);
    }

    #[test]
    fn highlights_use_utf16_offsets() {
        let mut e = Engine::open(None, CODEC).unwrap();
        e.put(doc("1", "!r", 1, "😀 hello world")).unwrap();
        e.flush().unwrap();
        let hit = &e.search("world", None, 5).unwrap()[0];
        assert_eq!(hit.highlights, vec![(9, 14)]);
    }

    #[test]
    fn knows_which_messages_it_has() {
        let e = engine();
        assert!(e.contains("3"));
        assert!(!e.contains("99"));
    }

    #[test]
    fn edits_replace_and_removals_remove() {
        let mut e = engine();
        e.put(doc("4", "!r", 4, "Shipping the release")).unwrap();
        e.remove("3").unwrap();
        e.flush().unwrap();
        assert!(ids(&e, "deploying", None).is_empty());
        assert_eq!(ids(&e, "shipping", None), ["4"]);
        assert!(ids(&e, "cafe", None).is_empty());
    }

    #[test]
    fn survives_restart_and_is_not_plain_on_disk() {
        let dir = std::env::temp_dir().join(format!("hearth-search-{}", std::process::id()));
        let log = dir.join("search.log");
        let _ = fs::remove_dir_all(&dir);
        {
            let mut e = Engine::open(Some(&log), CODEC).unwrap();
            e.put(doc("1", "!r", 1, "secret lasagna recipe")).unwrap();
            e.put(doc("2", "!r", 2, "other")).unwrap();
            e.remove("2").unwrap();
            e.flush().unwrap();
        }
        let raw = fs::read(&log).unwrap();
        assert!(!raw.windows(7).any(|w| w == b"lasagna"));
        let e = Engine::open(Some(&log), CODEC).unwrap();
        assert_eq!(ids(&e, "lasagna", None), ["1"]);
        assert!(ids(&e, "other", None).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_wrong_key_reads_nothing_instead_of_failing() {
        use anyhow::bail;
        let dir = std::env::temp_dir().join(format!("hearth-search-key-{}", std::process::id()));
        let log = dir.join("search.log");
        let _ = fs::remove_dir_all(&dir);
        {
            let mut e = Engine::open(Some(&log), CODEC).unwrap();
            e.put(doc("1", "!r", 1, "hello")).unwrap();
            e.flush().unwrap();
        }
        fn bad(_: &[u8]) -> Result<Vec<u8>> {
            bail!("wrong key")
        }
        let e = Engine::open(Some(&log), Codec { seal, open: bad }).unwrap();
        assert!(e.search("hello", None, 5).unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    /// Memory and speed on a synthetic account. Run by hand:
    /// `HEARTH_PROBE_N=100000 cargo test --release memory_probe -- --ignored --nocapture`
    #[test]
    #[ignore = "a measurement, not a check"]
    fn memory_probe() {
        use std::time::Instant;

        #[cfg(windows)]
        fn rss_mb() -> f64 {
            let out = std::process::Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    &format!("(Get-Process -Id {}).WorkingSet64", std::process::id()),
                ])
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout)
                .trim()
                .parse::<f64>()
                .unwrap_or(0.0)
                / 1_048_576.0
        }

        // VmRSS is in kB.
        #[cfg(target_os = "linux")]
        fn rss_mb() -> f64 {
            std::fs::read_to_string("/proc/self/status")
                .ok()
                .and_then(|s| {
                    s.lines()
                        .find_map(|l| l.strip_prefix("VmRSS:"))
                        .and_then(|v| v.split_whitespace().next()?.parse::<f64>().ok())
                })
                .unwrap_or(0.0)
                / 1024.0
        }

        // No probe on other platforms.
        #[cfg(not(any(windows, target_os = "linux")))]
        fn rss_mb() -> f64 {
            0.0
        }

        let n: usize = std::env::var("HEARTH_PROBE_N")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(100_000);
        // A 6000-word vocabulary, drawn with a Zipf-like skew.
        let vocab: Vec<String> = (0..6000)
            .map(|i| {
                let len = 3 + (i * 7) % 8;
                (0..len)
                    .map(|k| (b'a' + ((i * 31 + k * 17 + k * k) % 26) as u8) as char)
                    .collect::<String>()
                    + (i % 13).to_string().as_str()
            })
            .collect();
        let mut seed = 0x9E3779B97F4A7C15u64;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let dir = std::env::temp_dir().join(format!("hearth-probe-{}", std::process::id()));
        let log = dir.join("search.log");
        let _ = fs::remove_dir_all(&dir);

        let base = rss_mb();
        let started = Instant::now();
        let mut text_bytes = 0usize;
        {
            let mut e = Engine::open(Some(&log), CODEC).unwrap();
            for i in 0..n {
                let words = 4 + (next() % 20) as usize;
                let body: Vec<&str> = (0..words)
                    .map(|_| {
                        let r = (next() % 1_000_000) as f64 / 1_000_000.0;
                        &vocab[((r * r * r) * vocab.len() as f64) as usize % vocab.len()][..]
                    })
                    .collect();
                let body = body.join(" ");
                text_bytes += body.len();
                e.put(doc(
                    &i.to_string(),
                    &format!("!room{}", i % 80),
                    i as u64,
                    &body,
                ))
                .unwrap();
            }
            e.flush().unwrap();
            println!(
                "indexed {n} messages ({:.1} MB of text) in {:.1}s",
                text_bytes as f64 / 1e6,
                started.elapsed().as_secs_f64()
            );
            println!(
                "RSS after indexing: {:.0} MB (baseline {:.0} MB)",
                rss_mb(),
                base
            );
        }
        println!("RSS after dropping the engine: {:.0} MB", rss_mb());
        println!(
            "log on disk: {:.1} MB",
            fs::metadata(&log).unwrap().len() as f64 / 1e6
        );

        let started = Instant::now();
        let e = Engine::open(Some(&log), CODEC).unwrap();
        println!(
            "restart: replayed {} messages in {:.1}s",
            e.len(),
            started.elapsed().as_secs_f64()
        );
        println!("RSS after restart replay: {:.0} MB", rss_mb());

        for q in [
            vocab[10].as_str(),
            &vocab[200][..4],
            &format!("{} {}", vocab[5], vocab[40]),
            "zzzzqqq",
            &vocab[3000],
        ] {
            let started = Instant::now();
            let hits = e.search(q, None, 50).unwrap();
            println!(
                "search {q:?}: {} hits in {:.0} ms",
                hits.len(),
                started.elapsed().as_secs_f64() * 1000.0
            );
        }
        let started = Instant::now();
        let hits = e.search(&vocab[10], Some("!room7"), 50).unwrap();
        println!(
            "search in one room: {} hits in {:.0} ms",
            hits.len(),
            started.elapsed().as_secs_f64() * 1000.0
        );
        println!("RSS after searches: {:.0} MB", rss_mb());
        let _ = fs::remove_dir_all(&dir);
    }
}
