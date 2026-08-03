use async_trait::async_trait;
use futures::{future::join_all, StreamExt};
use sparky_ai::{
    AssistantMessageEvent, CompletionOptions, LlmProvider, Message, ToolCall, UsageStats,
};
use sparky_compaction::CompactionEngine;
use sparky_config::{max_output_tokens_for_model, DEFAULT_MAX_TURNS};
use sparky_extensions::{EventBus, SparkyEvent};
use sparky_prompt::PromptBuilder;
use sparky_session::SessionManager;
use sparky_tools::{is_plan_safe_tool, ToolExecutionMode, ToolRegistry};
use std::collections::HashMap;
use std::sync::Arc;

pub struct AgentLoopOptions {
    pub cwd: String,
    pub model_name: String,
    pub max_turns: usize,
    pub temperature: Option<f32>,
    pub reasoning_effort: Option<String>,
    pub append_system_prompt: Option<String>,
    pub runtime_mode: RuntimeMode,
    pub interaction_mode: InteractionMode,
    pub approval_handler: Option<Arc<dyn ToolApprovalHandler>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeMode {
    ApprovalRequired,
    AutoAcceptEdits,
    FullAccess,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InteractionMode {
    Default,
    Plan,
}

const PLAN_MODE_SYSTEM_PROMPT: &str = "You are in Plan mode. Produce a decision-complete implementation plan, not an implementation. You may inspect the workspace, search files, inspect read-only browser/context sources, and use the ask tool to ask the user questions with multiple answer choices. Do not write, edit, delete, move, rename, copy, install, deploy, commit, send, click, type, run commands, execute code, or otherwise mutate the workspace or external systems. Do not claim that any change was made. When enough information is gathered, return exactly one <proposed_plan> block containing the plan in Markdown and stop so the user can switch to Build mode. The next Build-mode turn will receive the normal system prompt and the full tool set again.";

pub struct ToolApprovalRequest {
    pub request_id: String,
    pub tool_name: String,
    pub arguments: serde_json::Value,
}

#[async_trait]
pub trait ToolApprovalHandler: Send + Sync {
    async fn request_approval(&self, request: ToolApprovalRequest) -> anyhow::Result<bool>;
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use futures::stream;
    use sparky_ai::EventStream;
    use sparky_tools::{Tool, ToolExecutionResult};
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct StreamingProvider;

    struct ToolLimitProvider {
        calls: std::sync::atomic::AtomicUsize,
    }

    struct MalformedToolArgumentsProvider {
        calls: std::sync::atomic::AtomicUsize,
    }

    struct ParallelToolsProvider {
        calls: std::sync::atomic::AtomicUsize,
    }

    struct BarrierTool {
        name: &'static str,
        barrier: Arc<tokio::sync::Barrier>,
    }

    #[async_trait]
    impl Tool for BarrierTool {
        fn name(&self) -> &str {
            self.name
        }

        fn label(&self) -> &str {
            self.name
        }

        fn description(&self) -> &str {
            "Wait for another parallel tool"
        }

        fn parameters(&self) -> serde_json::Value {
            serde_json::json!({ "type": "object" })
        }

        fn execution_mode(&self) -> ToolExecutionMode {
            ToolExecutionMode::Parallel
        }

        async fn execute(
            &self,
            _args: serde_json::Value,
            _cwd: &str,
        ) -> anyhow::Result<ToolExecutionResult> {
            self.barrier.wait().await;
            Ok(ToolExecutionResult::success(self.name))
        }
    }

    #[async_trait]
    impl LlmProvider for StreamingProvider {
        fn provider_name(&self) -> &str {
            "test"
        }

        async fn complete(
            &self,
            _messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<Message> {
            anyhow::bail!("the streaming agent loop must not call complete")
        }

        async fn stream(
            &self,
            _messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<EventStream> {
            Ok(Box::pin(stream::iter(vec![
                AssistantMessageEvent::TextDelta("Hel".to_string()),
                AssistantMessageEvent::TextDelta("lo".to_string()),
                AssistantMessageEvent::Done { usage: None },
            ])))
        }
    }

    #[async_trait]
    impl LlmProvider for ToolLimitProvider {
        fn provider_name(&self) -> &str {
            "test"
        }

        async fn complete(
            &self,
            _messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<Message> {
            anyhow::bail!("the streaming agent loop must not call complete")
        }

        async fn stream(
            &self,
            _messages: &[Message],
            options: &CompletionOptions,
        ) -> anyhow::Result<EventStream> {
            let call = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if call == 0 {
                assert!(!options.tools.is_empty());
                return Ok(Box::pin(stream::iter(vec![
                    AssistantMessageEvent::TextDelta("Let me inspect the file.".to_string()),
                    AssistantMessageEvent::ToolCallDelta {
                        id: "call-1".to_string(),
                        name: "read".to_string(),
                        arguments_delta: r#"{"path":"README.md"}"#.to_string(),
                    },
                    AssistantMessageEvent::Done { usage: None },
                ])));
            }

            assert!(options.tools.is_empty());
            Ok(Box::pin(stream::iter(vec![
                AssistantMessageEvent::TextDelta(
                    "I inspected the file and saved the completed work.".to_string(),
                ),
                AssistantMessageEvent::Done { usage: None },
            ])))
        }
    }

    #[async_trait]
    impl LlmProvider for MalformedToolArgumentsProvider {
        fn provider_name(&self) -> &str {
            "test"
        }

        async fn complete(
            &self,
            _messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<Message> {
            anyhow::bail!("the streaming agent loop must not call complete")
        }

        async fn stream(
            &self,
            messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<EventStream> {
            let call = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if call == 0 {
                return Ok(Box::pin(stream::iter(vec![
                    AssistantMessageEvent::ToolCallDelta {
                        id: "bad-call".to_string(),
                        name: "read".to_string(),
                        arguments_delta: r#"{"path":"README.md""#.to_string(),
                    },
                    AssistantMessageEvent::Done { usage: None },
                ])));
            }

            let parse_error = messages
                .iter()
                .filter_map(|message| message.tool_result.as_ref())
                .find(|result| result.tool_call_id == "bad-call")
                .expect("malformed arguments should be returned to the model");
            assert!(parse_error.is_error);
            // The truncated JSON triggers the EOF-specific helpful message
            assert!(
                parse_error.output.contains("truncated")
                    || parse_error
                        .output
                        .contains("Failed to parse arguments JSON")
            );

            Ok(Box::pin(stream::iter(vec![
                AssistantMessageEvent::TextDelta("Recovered from malformed arguments.".to_string()),
                AssistantMessageEvent::Done { usage: None },
            ])))
        }
    }

    #[async_trait]
    impl LlmProvider for ParallelToolsProvider {
        fn provider_name(&self) -> &str {
            "test"
        }

        async fn complete(
            &self,
            _messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<Message> {
            anyhow::bail!("the streaming agent loop must not call complete")
        }

        async fn stream(
            &self,
            messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<EventStream> {
            let call = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if call == 0 {
                return Ok(Box::pin(stream::iter(vec![
                    AssistantMessageEvent::ToolCallDelta {
                        id: "call-first".to_string(),
                        name: "parallel-first".to_string(),
                        arguments_delta: "{}".to_string(),
                    },
                    AssistantMessageEvent::ToolCallDelta {
                        id: "call-second".to_string(),
                        name: "parallel-second".to_string(),
                        arguments_delta: "{}".to_string(),
                    },
                    AssistantMessageEvent::Done { usage: None },
                ])));
            }

            let result_ids: Vec<_> = messages
                .iter()
                .filter_map(|message| message.tool_result.as_ref())
                .map(|result| result.tool_call_id.as_str())
                .collect();
            assert_eq!(result_ids, vec!["call-first", "call-second"]);
            Ok(Box::pin(stream::iter(vec![
                AssistantMessageEvent::TextDelta("Both tools completed.".to_string()),
                AssistantMessageEvent::Done { usage: None },
            ])))
        }
    }

    fn temporary_workspace() -> PathBuf {
        static NEXT_WORKSPACE_ID: std::sync::atomic::AtomicU64 =
            std::sync::atomic::AtomicU64::new(0);
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock should be after unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!(
            "sparky-streaming-test-{}-{suffix}-{}",
            std::process::id(),
            NEXT_WORKSPACE_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ))
    }

    async fn remove_temporary_workspace(workspace: PathBuf) {
        let mut last_error = None;
        for _ in 0..10 {
            match tokio::fs::remove_dir_all(&workspace).await {
                Ok(()) => return,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
                Err(error) => last_error = Some(error),
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!(
            "failed to remove temporary workspace {}: {}",
            workspace.display(),
            last_error.expect("cleanup attempts should record an error")
        );
    }

    #[tokio::test]
    async fn forwards_deltas_while_reconstructing_the_final_message() {
        let workspace = temporary_workspace();
        tokio::fs::create_dir_all(&workspace).await.unwrap();
        let cwd = workspace.to_string_lossy().to_string();
        let mut session = SessionManager::create_new(&cwd, None).await.unwrap();
        let agent = AgentLoop::new(
            Arc::new(StreamingProvider),
            ToolRegistry::new(),
            EventBus::new(),
            AgentLoopOptions {
                cwd,
                max_turns: 1,
                ..AgentLoopOptions::default()
            },
        );
        let mut deltas = Vec::new();

        let response = agent
            .run_turn_streaming("Say hello", &mut session, |event| {
                if let AssistantMessageEvent::TextDelta(delta) = event {
                    deltas.push(delta.clone());
                }
            })
            .await
            .unwrap();

        assert_eq!(deltas, vec!["Hel", "lo"]);
        assert_eq!(response, "Hello");
        remove_temporary_workspace(workspace).await;
    }

    #[tokio::test]
    async fn forces_a_closing_response_after_the_tool_turn_limit() {
        let workspace = temporary_workspace();
        tokio::fs::create_dir_all(&workspace).await.unwrap();
        tokio::fs::write(workspace.join("README.md"), "test content\n")
            .await
            .unwrap();
        let cwd = workspace.to_string_lossy().to_string();
        let mut session = SessionManager::create_new(&cwd, None).await.unwrap();
        let provider = Arc::new(ToolLimitProvider {
            calls: std::sync::atomic::AtomicUsize::new(0),
        });
        let agent = AgentLoop::new(
            provider.clone(),
            ToolRegistry::new(),
            EventBus::new(),
            AgentLoopOptions {
                cwd,
                max_turns: 1,
                ..AgentLoopOptions::default()
            },
        );
        let mut deltas = Vec::new();

        let response = agent
            .run_turn_streaming("Inspect the file", &mut session, |event| {
                if let AssistantMessageEvent::TextDelta(delta) = event {
                    deltas.push(delta.clone());
                }
            })
            .await
            .unwrap();

        assert_eq!(provider.calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        assert_eq!(
            deltas,
            vec![
                "Let me inspect the file.",
                "I inspected the file and saved the completed work."
            ]
        );
        assert_eq!(
            response,
            "Let me inspect the file.I inspected the file and saved the completed work."
        );
        remove_temporary_workspace(workspace).await;
    }

    #[tokio::test]
    async fn returns_malformed_tool_arguments_to_the_model_as_an_error_result() {
        let workspace = temporary_workspace();
        tokio::fs::create_dir_all(&workspace).await.unwrap();
        let cwd = workspace.to_string_lossy().to_string();
        let mut session = SessionManager::create_new(&cwd, None).await.unwrap();
        let provider = Arc::new(MalformedToolArgumentsProvider {
            calls: std::sync::atomic::AtomicUsize::new(0),
        });
        let agent = AgentLoop::new(
            provider.clone(),
            ToolRegistry::new(),
            EventBus::new(),
            AgentLoopOptions {
                cwd,
                max_turns: 2,
                ..AgentLoopOptions::default()
            },
        );

        let response = agent
            .run_turn("Trigger a malformed tool call", &mut session)
            .await
            .unwrap();

        assert_eq!(response, "Recovered from malformed arguments.");
        assert_eq!(provider.calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        drop(agent);
        drop(provider);
        drop(session);
        remove_temporary_workspace(workspace).await;
    }

    #[tokio::test]
    async fn executes_parallel_tools_concurrently_and_records_results_in_call_order() {
        let workspace = temporary_workspace();
        tokio::fs::create_dir_all(&workspace).await.unwrap();
        let cwd = workspace.to_string_lossy().to_string();
        let mut session = SessionManager::create_new(&cwd, None).await.unwrap();
        let barrier = Arc::new(tokio::sync::Barrier::new(2));
        let mut registry = ToolRegistry::default();
        registry.register(Arc::new(BarrierTool {
            name: "parallel-first",
            barrier: barrier.clone(),
        }));
        registry.register(Arc::new(BarrierTool {
            name: "parallel-second",
            barrier,
        }));
        let agent = AgentLoop::new(
            Arc::new(ParallelToolsProvider {
                calls: std::sync::atomic::AtomicUsize::new(0),
            }),
            registry,
            EventBus::new(),
            AgentLoopOptions {
                cwd,
                max_turns: 2,
                ..AgentLoopOptions::default()
            },
        );

        let response = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            agent.run_turn("Run both tools", &mut session),
        )
        .await
        .expect("parallel tools should meet at the barrier")
        .unwrap();

        assert_eq!(response, "Both tools completed.");
        drop(agent);
        drop(session);
        remove_temporary_workspace(workspace).await;
    }
}

impl Default for AgentLoopOptions {
    fn default() -> Self {
        Self {
            cwd: ".".to_string(),
            model_name: "gpt-4o".to_string(),
            max_turns: DEFAULT_MAX_TURNS,
            temperature: Some(0.7),
            reasoning_effort: None,
            append_system_prompt: None,
            runtime_mode: RuntimeMode::FullAccess,
            interaction_mode: InteractionMode::Default,
            approval_handler: None,
        }
    }
}

pub struct AgentLoop {
    provider: Arc<dyn LlmProvider>,
    tool_registry: ToolRegistry,
    event_bus: EventBus,
    compaction: CompactionEngine,
    options: AgentLoopOptions,
}

impl AgentLoop {
    pub fn new(
        provider: Arc<dyn LlmProvider>,
        tool_registry: ToolRegistry,
        event_bus: EventBus,
        options: AgentLoopOptions,
    ) -> Self {
        Self {
            provider,
            tool_registry,
            event_bus,
            compaction: CompactionEngine::default(),
            options,
        }
    }

    pub async fn run_turn(
        &self,
        user_prompt: &str,
        session: &mut SessionManager,
    ) -> anyhow::Result<String> {
        self.run_turn_streaming(user_prompt, session, |_| {}).await
    }

    pub async fn run_turn_streaming<F>(
        &self,
        user_prompt: &str,
        session: &mut SessionManager,
        mut on_event: F,
    ) -> anyhow::Result<String>
    where
        F: FnMut(&AssistantMessageEvent),
    {
        let in_plan_mode = matches!(self.options.interaction_mode, InteractionMode::Plan);
        let tools_schemas = if in_plan_mode {
            self.tool_registry.get_plan_schemas()
        } else {
            self.tool_registry.get_schemas()
        };

        let plan_prompt = in_plan_mode.then_some(PLAN_MODE_SYSTEM_PROMPT);
        let append_prompt = [self.options.append_system_prompt.as_deref(), plan_prompt]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n\n");
        let prompt_builder = PromptBuilder::new(&self.options.cwd)
            .with_append_prompt((!append_prompt.is_empty()).then_some(append_prompt));
        let system_prompt = prompt_builder.build().await;

        self.event_bus.emit(&SparkyEvent::BeforeAgentStart {
            prompt: user_prompt.to_string(),
            system_prompt: system_prompt.clone(),
        });

        // Add user message to session if non-empty
        if !user_prompt.trim().is_empty() {
            session.append_message(Message::user(user_prompt)).await?;
        }

        self.event_bus.emit(&SparkyEvent::AgentStart);

        let mut turn_count = 0;
        let mut completed_naturally = false;
        let mut final_response = String::new();
        let mut cumulative_usage = UsageStats {
            prompt_tokens: 0,
            completion_tokens: 0,
            total_tokens: 0,
        };

        while turn_count < self.options.max_turns {
            turn_count += 1;

            self.event_bus.emit(&SparkyEvent::TurnStart {
                turn_index: turn_count,
            });

            let mut context_messages = vec![Message::system(&system_prompt)];
            context_messages.extend(session.build_context_messages());

            let completion_options = CompletionOptions {
                model: self.options.model_name.clone(),
                temperature: self.options.temperature,
                max_tokens: Some(max_output_tokens_for_model(&self.options.model_name)),
                reasoning_effort: self.options.reasoning_effort.clone(),
                tools: tools_schemas.clone(),
                ..Default::default()
            };

            let mut event_stream = match self
                .provider
                .stream(&context_messages, &completion_options)
                .await
            {
                Ok(stream) => stream,
                Err(e) => {
                    tracing::error!("LLM stream failed: {}", e);
                    return Err(e);
                }
            };

            let mut text_output = String::new();
            let mut tool_call_parts: Vec<(String, String, String)> = Vec::new();
            while let Some(event) = event_stream.next().await {
                on_event(&event);
                match event {
                    AssistantMessageEvent::TextDelta(delta) => {
                        text_output.push_str(&delta);
                    }
                    AssistantMessageEvent::ToolCallDelta {
                        id,
                        name,
                        arguments_delta,
                    } => {
                        if let Some((_, stored_name, stored_arguments)) = tool_call_parts
                            .iter_mut()
                            .find(|(stored_id, _, _)| *stored_id == id)
                        {
                            if !name.is_empty() {
                                *stored_name = name;
                            }
                            stored_arguments.push_str(&arguments_delta);
                        } else {
                            tool_call_parts.push((id, name, arguments_delta));
                        }
                    }
                    AssistantMessageEvent::Error(message) => anyhow::bail!(message),
                    AssistantMessageEvent::Done { usage: Some(usage) } => {
                        self.record_usage(&mut cumulative_usage, &usage);
                    }
                    AssistantMessageEvent::ThinkingDelta(_)
                    | AssistantMessageEvent::Done { usage: None } => {}
                }
            }

            let mut malformed_arguments = HashMap::new();
            let tool_calls: Vec<ToolCall> = tool_call_parts
                .into_iter()
                .map(|(id, name, arguments)| {
                    let parsed_arguments = match serde_json::from_str(&arguments) {
                        Ok(arguments) => arguments,
                        Err(err) => {
                            let err_str = err.to_string();
                            let message = if err_str.contains("EOF while parsing") {
                                "The tool call JSON was truncated mid-content. The file content is too large for a single write. Split the content into smaller files or write the file in multiple smaller steps. Do NOT retry the exact same large write.".to_string()
                            } else {
                                format!("Failed to parse arguments JSON: {err}")
                            };
                            tracing::error!(
                                tool_call_id = %id,
                                tool_name = %name,
                                error = %err,
                                arguments_len = arguments.len(),
                                "LLM returned malformed tool arguments"
                            );
                            malformed_arguments.insert(id.clone(), message);
                            serde_json::json!({})
                        }
                    };

                    ToolCall {
                        id,
                        name,
                        arguments: parsed_arguments,
                    }
                })
                .collect();
            let mut assistant_msg = Message::assistant(
                text_output.clone(),
                if tool_calls.is_empty() {
                    None
                } else {
                    Some(tool_calls)
                },
            );
            assistant_msg.provider = Some(self.provider.provider_name().to_string());
            assistant_msg.model = Some(self.options.model_name.clone());

            if !text_output.is_empty() {
                final_response.push_str(&text_output);
            }

            session.append_message(assistant_msg.clone()).await?;

            let tool_calls = assistant_msg.tool_calls.clone().unwrap_or_default();

            if tool_calls.is_empty() {
                self.event_bus.emit(&SparkyEvent::TurnEnd {
                    turn_index: turn_count,
                });
                completed_naturally = true;
                break;
            }

            // Execute sequential tools in place and adjacent parallel tools as a batch.
            let mut tool_index = 0;
            while tool_index < tool_calls.len() {
                let tool_call = &tool_calls[tool_index];
                if let Some(error) = malformed_arguments.remove(&tool_call.id) {
                    self.record_tool_call_error(tool_call, error, session)
                        .await?;
                    tool_index += 1;
                    continue;
                }

                if self.execution_mode(tool_call) == ToolExecutionMode::Sequential {
                    self.execute_tool_call(tool_call, session).await?;
                    tool_index += 1;
                    continue;
                }

                let mut batch_end = tool_index + 1;
                while batch_end < tool_calls.len()
                    && !malformed_arguments.contains_key(&tool_calls[batch_end].id)
                    && self.execution_mode(&tool_calls[batch_end]) == ToolExecutionMode::Parallel
                {
                    batch_end += 1;
                }

                let results = join_all(
                    tool_calls[tool_index..batch_end]
                        .iter()
                        .map(|call| self.execute_tool_call_result(call)),
                )
                .await;
                for (call, result) in tool_calls[tool_index..batch_end].iter().zip(results) {
                    self.append_tool_result(call, result, session).await?;
                }
                tool_index = batch_end;
            }

            self.event_bus.emit(&SparkyEvent::TurnEnd {
                turn_index: turn_count,
            });

            // Check compaction
            let context_window =
                CompactionEngine::context_window_for_model(&self.options.model_name);
            let _ = self
                .compaction
                .compact(
                    session,
                    self.provider.clone(),
                    &self.options.model_name,
                    context_window,
                )
                .await;
        }

        if !completed_naturally {
            tracing::warn!(
                "Agent loop reached maximum turns limit ({}); requesting a final response without tools",
                self.options.max_turns
            );
            turn_count += 1;
            self.event_bus.emit(&SparkyEvent::TurnStart {
                turn_index: turn_count,
            });

            let mut context_messages = vec![Message::system(&system_prompt)];
            context_messages.extend(session.build_context_messages());
            context_messages.push(Message::user(
                "You have reached the tool-call limit. Do not call any more tools. Give the user a concise final response now. Summarize what you completed, what remains, and the current verification status. Never end with an unfinished sentence or a promise to perform another action.",
            ));
            let completion_options = CompletionOptions {
                model: self.options.model_name.clone(),
                temperature: self.options.temperature,
                max_tokens: Some(max_output_tokens_for_model(&self.options.model_name)),
                reasoning_effort: self.options.reasoning_effort.clone(),
                tools: Vec::new(),
                ..Default::default()
            };
            let mut event_stream = self
                .provider
                .stream(&context_messages, &completion_options)
                .await?;
            let mut closing_response = String::new();
            while let Some(event) = event_stream.next().await {
                on_event(&event);
                match event {
                    AssistantMessageEvent::TextDelta(delta) => closing_response.push_str(&delta),
                    AssistantMessageEvent::Error(message) => anyhow::bail!(message),
                    AssistantMessageEvent::Done { usage: Some(usage) } => {
                        self.record_usage(&mut cumulative_usage, &usage);
                    }
                    AssistantMessageEvent::ThinkingDelta(_)
                    | AssistantMessageEvent::ToolCallDelta { .. }
                    | AssistantMessageEvent::Done { usage: None } => {}
                }
            }
            if closing_response.trim().is_empty() {
                closing_response = "I reached the tool-call limit before I could finish. The completed changes are saved, but additional work or verification may still be needed.".to_string();
                on_event(&AssistantMessageEvent::TextDelta(closing_response.clone()));
            }
            final_response.push_str(&closing_response);
            session
                .append_message(Message::assistant(closing_response, None))
                .await?;
            self.event_bus.emit(&SparkyEvent::TurnEnd {
                turn_index: turn_count,
            });
        }

        self.event_bus.emit(&SparkyEvent::AgentEnd);
        Ok(final_response)
    }

    async fn execute_tool_call(
        &self,
        tool_call: &ToolCall,
        session: &mut SessionManager,
    ) -> anyhow::Result<()> {
        let result = self.execute_tool_call_result(tool_call).await;
        self.append_tool_result(tool_call, result, session).await
    }

    fn record_usage(&self, cumulative: &mut UsageStats, usage: &UsageStats) {
        cumulative.prompt_tokens = cumulative.prompt_tokens.saturating_add(usage.prompt_tokens);
        cumulative.completion_tokens = cumulative
            .completion_tokens
            .saturating_add(usage.completion_tokens);
        cumulative.total_tokens = cumulative.total_tokens.saturating_add(usage.total_tokens);
        self.event_bus.emit(&SparkyEvent::UsageUpdate {
            prompt_tokens: usage.prompt_tokens,
            completion_tokens: usage.completion_tokens,
            total_tokens: usage.total_tokens,
            cumulative_total_tokens: cumulative.total_tokens as u64,
        });
    }

    fn execution_mode(&self, tool_call: &ToolCall) -> ToolExecutionMode {
        self.tool_registry
            .get(&tool_call.name)
            .map(|tool| tool.execution_mode())
            .unwrap_or(ToolExecutionMode::Sequential)
    }

    async fn execute_tool_call_result(
        &self,
        tool_call: &ToolCall,
    ) -> sparky_tools::ToolExecutionResult {
        if !self.tool_allowed_in_mode(&tool_call.name) {
            return sparky_tools::ToolExecutionResult::error(
                "This tool is unavailable in the selected Plan mode.",
            );
        }

        if self.tool_requires_approval(&tool_call.name) {
            let approved = match &self.options.approval_handler {
                Some(handler) => handler
                    .request_approval(ToolApprovalRequest {
                        request_id: tool_call.id.clone(),
                        tool_name: tool_call.name.clone(),
                        arguments: tool_call.arguments.clone(),
                    })
                    .await
                    .unwrap_or(false),
                None => false,
            };
            if !approved {
                return sparky_tools::ToolExecutionResult::error(
                    "The user did not approve this tool call.",
                );
            }
        }

        self.event_bus.emit(&SparkyEvent::ToolExecutionStart {
            tool_call_id: tool_call.id.clone(),
            tool_name: tool_call.name.clone(),
            arguments: tool_call.arguments.clone(),
        });

        let result = if let Some(tool) = self.tool_registry.get(&tool_call.name) {
            match tool
                .execute(tool_call.arguments.clone(), &self.options.cwd)
                .await
            {
                Ok(res) => res,
                Err(e) => {
                    sparky_tools::ToolExecutionResult::error(format!("Tool execution error: {}", e))
                }
            }
        } else {
            sparky_tools::ToolExecutionResult::error(format!("Unknown tool: {}", tool_call.name))
        };

        self.event_bus.emit(&SparkyEvent::ToolExecutionEnd {
            tool_call_id: tool_call.id.clone(),
            tool_name: tool_call.name.clone(),
            output: result.output.clone(),
            is_error: result.is_error,
        });

        result
    }

    fn tool_allowed_in_mode(&self, tool_name: &str) -> bool {
        if !matches!(self.options.interaction_mode, InteractionMode::Plan) {
            return true;
        }
        self.tool_registry
            .get(tool_name)
            .map(|tool| is_plan_safe_tool(tool.name(), tool.description()))
            .unwrap_or(false)
    }

    fn tool_requires_approval(&self, tool_name: &str) -> bool {
        if matches!(self.options.interaction_mode, InteractionMode::Plan)
            && self.tool_allowed_in_mode(tool_name)
        {
            return false;
        }
        match self.options.runtime_mode {
            RuntimeMode::FullAccess => false,
            RuntimeMode::ApprovalRequired => {
                tool_name != "read"
                    && tool_name != "ls"
                    && tool_name != "grep"
                    && tool_name != "find"
                    && tool_name != "ask"
            }
            RuntimeMode::AutoAcceptEdits => !matches!(
                tool_name,
                "read" | "ls" | "grep" | "find" | "write" | "edit" | "ask"
            ),
        }
    }

    async fn append_tool_result(
        &self,
        tool_call: &ToolCall,
        result: sparky_tools::ToolExecutionResult,
        session: &mut SessionManager,
    ) -> anyhow::Result<()> {
        session
            .append_message(Message::tool_result(
                tool_call.id.clone(),
                result.output,
                result.is_error,
            ))
            .await?;
        Ok(())
    }

    async fn record_tool_call_error(
        &self,
        tool_call: &ToolCall,
        error: String,
        session: &mut SessionManager,
    ) -> anyhow::Result<()> {
        self.event_bus.emit(&SparkyEvent::ToolExecutionStart {
            tool_call_id: tool_call.id.clone(),
            tool_name: tool_call.name.clone(),
            arguments: tool_call.arguments.clone(),
        });
        self.event_bus.emit(&SparkyEvent::ToolExecutionEnd {
            tool_call_id: tool_call.id.clone(),
            tool_name: tool_call.name.clone(),
            output: error.clone(),
            is_error: true,
        });
        session
            .append_message(Message::tool_result(tool_call.id.clone(), error, true))
            .await?;
        Ok(())
    }
}
