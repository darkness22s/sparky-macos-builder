use sparky_ai::{CompletionOptions, LlmProvider, Message};
use sparky_session::{SessionEntry, SessionManager};
use std::sync::Arc;
use uuid::Uuid;

const KEEP_RECENT_TOKENS: usize = 20_000;

#[derive(Debug, Clone)]
pub struct ContextUsage {
    pub estimated_tokens: usize,
    pub max_tokens: usize,
    pub percentage: f32,
}

pub struct CompactionEngine {
    threshold_percent: f32,
}

impl Default for CompactionEngine {
    fn default() -> Self {
        Self {
            threshold_percent: 80.0,
        }
    }
}

impl CompactionEngine {
    pub fn new(threshold_percent: f32) -> Self {
        Self { threshold_percent }
    }

    pub fn estimate_tokens(messages: &[Message]) -> usize {
        let mut char_count = 0;
        for msg in messages {
            char_count += msg.text().len();
        }
        // Approximate 4 chars per token
        char_count / 4
    }

    pub fn context_window_for_model(model_name: &str) -> usize {
        let model_name = model_name.to_ascii_lowercase();
        if model_name.contains("gemini-1.5-pro") {
            1_048_576
        } else if model_name.contains("claude-3-5-sonnet") {
            200_000
        } else if model_name.contains("gpt-4o") {
            128_000
        } else {
            sparky_config::DEFAULT_CONTEXT_WINDOW_TOKENS
        }
    }

    pub fn calculate_usage(&self, messages: &[Message], max_context_window: usize) -> ContextUsage {
        let estimated = Self::estimate_tokens(messages);
        let pct = if max_context_window > 0 {
            (estimated as f32 / max_context_window as f32) * 100.0
        } else {
            0.0
        };

        ContextUsage {
            estimated_tokens: estimated,
            max_tokens: max_context_window,
            percentage: pct,
        }
    }

    pub fn should_compact(&self, usage: &ContextUsage) -> bool {
        usage.percentage >= self.threshold_percent
    }

    pub async fn compact(
        &self,
        session: &mut SessionManager,
        provider: Arc<dyn LlmProvider>,
        model_name: &str,
        max_context_window: usize,
    ) -> anyhow::Result<bool> {
        let messages = session.build_context_messages();
        let usage = self.calculate_usage(&messages, max_context_window);

        if !self.should_compact(&usage) || messages.len() < 4 {
            return Ok(false);
        }

        let first_kept_entry_id = session
            .first_entry_id_for_recent_tokens(KEEP_RECENT_TOKENS)
            .ok_or_else(|| anyhow::anyhow!("Cannot compact a session without message entries"))?;

        let prompt = vec![
            Message::system("You are a concise conversation summarizer. Summarize the key facts, decisions, file modifications, and ongoing goals from the conversation history below into a clean structured summary."),
            Message::user(format!("Summarize this conversation context:\n\n{:?}", messages)),
        ];

        let options = CompletionOptions {
            model: model_name.to_string(),
            temperature: Some(0.3),
            max_tokens: Some(1024),
            ..Default::default()
        };

        let summary_msg = provider.complete(&prompt, &options).await?;
        let summary_text = summary_msg.text();

        let compaction_entry = SessionEntry::Compaction {
            id: Uuid::new_v4().to_string(),
            parent_id: None,
            timestamp: chrono::Utc::now().to_rfc3339(),
            summary: summary_text,
            first_kept_entry_id: first_kept_entry_id.clone(),
            tokens_before: usage.estimated_tokens as u32,
        };

        session.append_entry(compaction_entry).await?;
        session.trim_entries_before(&first_kept_entry_id)?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_known_model_context_windows_and_default() {
        assert_eq!(
            CompactionEngine::context_window_for_model("gpt-4o-2024-11-20"),
            128_000
        );
        assert_eq!(
            CompactionEngine::context_window_for_model("CLAUDE-3-5-SONNET-LATEST"),
            200_000
        );
        assert_eq!(
            CompactionEngine::context_window_for_model("gemini-1.5-pro"),
            1_048_576
        );
        assert_eq!(
            CompactionEngine::context_window_for_model("local-unknown-model"),
            sparky_config::DEFAULT_CONTEXT_WINDOW_TOKENS
        );
    }
}
