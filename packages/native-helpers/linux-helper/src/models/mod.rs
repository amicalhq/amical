//! Protocol models generated from the zod schemas in packages/types
//! (`pnpm --filter @amical/types generate:all`).

#[rustfmt::skip]
mod generated;

pub use generated::*;

impl PasteTextResult {
    /// Nothing was pasted. With `clipboard_set` false the desktop puts the
    /// transcript on the clipboard itself and tells the user.
    pub fn failed(clipboard_set: bool, message: impl Into<String>) -> Self {
        Self {
            success: false,
            clipboard_set: Some(clipboard_set),
            message: Some(message.into()),
            reason: None,
            target_elevated: None,
        }
    }
}

impl GetSelectedTextViaCopyResult {
    pub fn failed(message: impl Into<String>) -> Self {
        Self {
            selected_text: None,
            clipboard_changed: false,
            message: Some(message.into()),
        }
    }
}
