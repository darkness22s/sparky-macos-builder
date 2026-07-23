use crate::events::SparkyEvent;
use boa_engine::{Context, Source};
use std::path::Path;
use tokio::fs;

pub struct JsExtensionRunner;

impl JsExtensionRunner {
    pub fn new() -> Self {
        Self
    }

    pub async fn load_extension_file(&self, path: &Path) -> anyhow::Result<()> {
        let source_code = fs::read_to_string(path).await?;
        let mut context = Context::default();

        let source = Source::from_bytes(source_code.as_bytes());
        match context.eval(source) {
            Ok(val) => {
                tracing::info!(
                    "Loaded JS extension {}: {:?}",
                    path.display(),
                    val.display()
                );
                Ok(())
            }
            Err(err) => {
                anyhow::bail!("Failed to execute JS extension {}: {}", path.display(), err);
            }
        }
    }

    pub async fn emit_event(&self, event: &SparkyEvent) -> anyhow::Result<()> {
        let _event_json = serde_json::to_string(event)?;
        Ok(())
    }
}
