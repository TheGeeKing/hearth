//! Creating polls, voting in them and ending them (MSC3381 polls, the
//! `org.matrix.msc3381.poll.*` events the SDK timeline understands).

use matrix_sdk::ruma::{
    EventId, UInt,
    events::{
        AnyMessageLikeEventContent,
        poll::{
            start::PollKind,
            unstable_end::UnstablePollEndEventContent,
            unstable_response::UnstablePollResponseEventContent,
            unstable_start::{
                NewUnstablePollStartEventContent, UnstablePollAnswer, UnstablePollAnswers,
                UnstablePollStartContentBlock, UnstablePollStartEventContent,
            },
        },
    },
};
use tauri::State;

use crate::rooms::{ChatState, timeline_in};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Most answers a poll may have (the spec's limit).
const MAX_ANSWERS: usize = 20;
const MAX_QUESTION_CHARS: usize = 340;
const MAX_ANSWER_CHARS: usize = 340;

/// The question and answers, checked and cleaned.
fn clean_poll(question: &str, answers: &[String]) -> CmdResult<(String, Vec<String>)> {
    let question = question.trim();
    if question.is_empty() {
        return Err("A poll needs a question".into());
    }
    if question.chars().count() > MAX_QUESTION_CHARS {
        return Err(format!(
            "The question is too long ({MAX_QUESTION_CHARS} characters at most)"
        ));
    }
    let answers: Vec<String> = answers
        .iter()
        .map(|a| a.trim().to_owned())
        .filter(|a| !a.is_empty())
        .collect();
    if answers.len() < 2 {
        return Err("A poll needs at least two answers".into());
    }
    if answers.len() > MAX_ANSWERS {
        return Err(format!("A poll can have {MAX_ANSWERS} answers at most"));
    }
    if answers.iter().any(|a| a.chars().count() > MAX_ANSWER_CHARS) {
        return Err(format!(
            "An answer is too long ({MAX_ANSWER_CHARS} characters at most)"
        ));
    }
    for (i, a) in answers.iter().enumerate() {
        if answers[..i].iter().any(|b| b.eq_ignore_ascii_case(a)) {
            return Err(format!("\"{a}\" is listed twice"));
        }
    }
    Ok((question.to_owned(), answers))
}

/// What a client without polls shows.
fn fallback_text(question: &str, answers: &[String]) -> String {
    let list: Vec<String> = answers
        .iter()
        .enumerate()
        .map(|(i, a)| format!("{}. {a}", i + 1))
        .collect();
    format!("Poll: {question}\n{}", list.join("\n"))
}

#[tauri::command]
pub async fn create_poll(
    chat: State<'_, ChatState>,
    room_id: String,
    question: String,
    answers: Vec<String>,
    max_selections: u32,
    disclosed: bool,
    thread_id: Option<String>,
) -> CmdResult<()> {
    let (question, answers) = clean_poll(&question, &answers)?;
    let fallback = fallback_text(&question, &answers);
    let options: Vec<UnstablePollAnswer> = answers
        .iter()
        .enumerate()
        .map(|(i, text)| UnstablePollAnswer::new(format!("answer-{}", i + 1), text.clone()))
        .collect();
    let mut block = UnstablePollStartContentBlock::new(
        question,
        UnstablePollAnswers::try_from(options).map_err(err)?,
    );
    block.kind = if disclosed {
        PollKind::Disclosed
    } else {
        PollKind::Undisclosed
    };
    block.max_selections = UInt::from(max_selections.clamp(1, answers.len() as u32));
    let content = NewUnstablePollStartEventContent::plain_text(fallback, block);
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    timeline
        .send(AnyMessageLikeEventContent::UnstablePollStart(
            UnstablePollStartEventContent::New(content),
        ))
        .await
        .map_err(err)?;
    Ok(())
}

/// Choose these answers (by id) in a poll, replacing our earlier choice. An
/// empty list takes the vote back.
#[tauri::command]
pub async fn vote_poll(
    chat: State<'_, ChatState>,
    room_id: String,
    poll_event_id: String,
    answers: Vec<String>,
    thread_id: Option<String>,
) -> CmdResult<()> {
    let poll = EventId::parse(&poll_event_id).map_err(err)?;
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    timeline
        .send(AnyMessageLikeEventContent::UnstablePollResponse(
            UnstablePollResponseEventContent::new(answers, poll),
        ))
        .await
        .map_err(err)?;
    Ok(())
}

/// Close a poll: no more votes, and everyone sees the results.
#[tauri::command]
pub async fn end_poll(
    chat: State<'_, ChatState>,
    room_id: String,
    poll_event_id: String,
    thread_id: Option<String>,
) -> CmdResult<()> {
    let poll = EventId::parse(&poll_event_id).map_err(err)?;
    let timeline = timeline_in(&chat, &room_id, thread_id.as_deref()).await?;
    timeline
        .send(AnyMessageLikeEventContent::UnstablePollEnd(
            UnstablePollEndEventContent::new("The poll has ended.", poll),
        ))
        .await
        .map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(ToString::to_string).collect()
    }

    #[test]
    fn cleans_and_checks_a_poll() {
        let (q, a) = clean_poll("  Lunch? ", &strings(&["Pizza", " ", "Sushi "])).unwrap();
        assert_eq!(q, "Lunch?");
        assert_eq!(a, ["Pizza", "Sushi"]);
    }

    #[test]
    fn rejects_bad_polls() {
        assert!(clean_poll("", &strings(&["a", "b"])).is_err());
        assert!(clean_poll("q", &strings(&["only"])).is_err());
        assert!(clean_poll("q", &strings(&["Yes", "yes"])).is_err());
        let many: Vec<String> = (0..21).map(|i| format!("o{i}")).collect();
        assert!(clean_poll("q", &many).is_err());
        assert!(clean_poll(&"x".repeat(341), &strings(&["a", "b"])).is_err());
    }

    #[test]
    fn fallback_lists_the_answers() {
        assert_eq!(
            fallback_text("Lunch?", &strings(&["Pizza", "Sushi"])),
            "Poll: Lunch?\n1. Pizza\n2. Sushi"
        );
    }
}
