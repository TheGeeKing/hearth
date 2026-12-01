//! Serializable list diffs, forwarded to the frontend as-is.
//!
//! `matrix-sdk-ui` reports room-list and timeline changes as `VectorDiff`s
//! ("insert at 3", "set 12", ...). We map each item to a frontend view and
//! keep the diff shape, so the UI applies small updates instead of
//! re-rendering whole lists.

use eyeball_im::VectorDiff;
use serde::Serialize;

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum ListDiff<T> {
    Append { values: Vec<T> },
    Clear,
    PushFront { value: T },
    PushBack { value: T },
    PopFront,
    PopBack,
    Insert { index: usize, value: T },
    Set { index: usize, value: T },
    Remove { index: usize },
    Truncate { length: usize },
    Reset { values: Vec<T> },
}

impl<T> ListDiff<T> {
    pub fn map<U: Clone>(diff: VectorDiff<U>, mut f: impl FnMut(U) -> T) -> Self {
        match diff {
            VectorDiff::Append { values } => Self::Append {
                values: values.into_iter().map(f).collect(),
            },
            VectorDiff::Clear => Self::Clear,
            VectorDiff::PushFront { value } => Self::PushFront { value: f(value) },
            VectorDiff::PushBack { value } => Self::PushBack { value: f(value) },
            VectorDiff::PopFront => Self::PopFront,
            VectorDiff::PopBack => Self::PopBack,
            VectorDiff::Insert { index, value } => Self::Insert {
                index,
                value: f(value),
            },
            VectorDiff::Set { index, value } => Self::Set {
                index,
                value: f(value),
            },
            VectorDiff::Remove { index } => Self::Remove { index },
            VectorDiff::Truncate { length } => Self::Truncate { length },
            VectorDiff::Reset { values } => Self::Reset {
                values: values.into_iter().map(f).collect(),
            },
        }
    }
}
