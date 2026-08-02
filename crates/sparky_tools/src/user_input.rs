use async_trait::async_trait;
use serde_json::{json, Value};
use std::sync::Arc;

#[async_trait]
pub trait UserInputHandler: Send + Sync {
    async fn ask(&self, questions: Value) -> anyhow::Result<Value>;
}

pub struct AskTool {
    handler: Arc<dyn UserInputHandler>,
}

impl AskTool {
    pub fn new(handler: Arc<dyn UserInputHandler>) -> Self {
        Self { handler }
    }
}

#[async_trait]
impl crate::Tool for AskTool {
    fn name(&self) -> &str {
        "ask"
    }

    fn label(&self) -> &str {
        "Ask the user"
    }

    fn description(&self) -> &str {
        "Ask the user one or more focused questions. Each question may offer multiple choices and may allow multiple selections."
    }

    fn parameters(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "questions": {
                    "type": "array",
                    "description": "Questions to show to the user.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "header": { "type": "string" },
                            "question": { "type": "string" },
                            "options": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "label": { "type": "string" },
                                        "description": { "type": "string" }
                                    },
                                    "required": ["label", "description"]
                                }
                            },
                            "multiSelect": { "type": "boolean" }
                        },
                        "required": ["header", "question", "options"]
                    }
                }
            },
            "required": ["questions"]
        })
    }

    fn execution_mode(&self) -> crate::ToolExecutionMode {
        crate::ToolExecutionMode::Sequential
    }

    async fn execute(&self, args: Value, _cwd: &str) -> anyhow::Result<crate::ToolExecutionResult> {
        let questions = args
            .get("questions")
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("Missing 'questions' parameter"))?;
        let answers = self.handler.ask(questions).await?;
        Ok(crate::ToolExecutionResult::success(serde_json::to_string(
            &answers,
        )?))
    }
}
