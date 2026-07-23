use crate::types::{SessionEntry, SessionHeader, CURRENT_SESSION_VERSION};
use sparky_ai::Message;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tokio::fs::{self, OpenOptions};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

pub struct SessionManager {
    session_file: PathBuf,
    header: SessionHeader,
    entries: Vec<SessionEntry>,
    by_id: HashMap<String, SessionEntry>,
    leaf_id: Option<String>,
    first_kept_entry_id: Option<String>,
}

impl SessionManager {
    pub async fn create_new(cwd: &str, parent_session: Option<String>) -> anyhow::Result<Self> {
        let session_dir = Path::new(cwd).join(".sparky").join("sessions");
        fs::create_dir_all(&session_dir).await?;

        let id = Uuid::new_v4().to_string();
        let filename = format!("{}.jsonl", id);
        let session_file = session_dir.join(filename);

        let header = SessionHeader {
            r#type: "session".to_string(),
            version: CURRENT_SESSION_VERSION,
            id: id.clone(),
            timestamp: chrono::Utc::now().to_rfc3339(),
            cwd: cwd.to_string(),
            parent_session,
        };

        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&session_file)
            .await?;

        let header_str = serde_json::to_string(&header)?;
        file.write_all(format!("{}\n", header_str).as_bytes())
            .await?;

        Ok(Self {
            session_file,
            header,
            entries: Vec::new(),
            by_id: HashMap::new(),
            leaf_id: None,
            first_kept_entry_id: None,
        })
    }

    pub async fn load(cwd: &str, session_id: &str) -> anyhow::Result<Self> {
        let normalized_id = Uuid::parse_str(session_id)
            .map_err(|_| anyhow::anyhow!("Invalid Sparky session id"))?
            .to_string();
        let session_file = Path::new(cwd)
            .join(".sparky")
            .join("sessions")
            .join(format!("{}.jsonl", normalized_id));
        let content = fs::read_to_string(&session_file).await.map_err(|error| {
            anyhow::anyhow!(
                "Unable to resume Sparky session '{}' from '{}': {}",
                normalized_id,
                session_file.display(),
                error
            )
        })?;
        let mut lines = content.lines();
        let header_line = lines
            .next()
            .ok_or_else(|| anyhow::anyhow!("Sparky session file is empty"))?;
        let header: SessionHeader = serde_json::from_str(header_line)?;
        anyhow::ensure!(header.r#type == "session", "Invalid Sparky session header");
        anyhow::ensure!(
            header.version <= CURRENT_SESSION_VERSION,
            "Sparky session version {} is newer than supported version {}",
            header.version,
            CURRENT_SESSION_VERSION
        );
        anyhow::ensure!(
            header.id == normalized_id,
            "Sparky session header id does not match its filename"
        );

        let mut entries = Vec::new();
        let mut by_id = HashMap::new();
        let mut leaf_id = None;
        for (index, line) in lines.enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            let entry: SessionEntry = serde_json::from_str(line).map_err(|error| {
                anyhow::anyhow!(
                    "Invalid entry on line {} of Sparky session '{}': {}",
                    index + 2,
                    normalized_id,
                    error
                )
            })?;
            leaf_id = Some(entry.id().to_string());
            by_id.insert(entry.id().to_string(), entry.clone());
            entries.push(entry);
        }

        let first_kept_entry_id = entries.iter().rev().find_map(|entry| match entry {
            SessionEntry::Compaction {
                first_kept_entry_id,
                ..
            } => Some(first_kept_entry_id.clone()),
            _ => None,
        });

        let mut manager = Self {
            session_file,
            header,
            entries,
            by_id,
            leaf_id,
            first_kept_entry_id: first_kept_entry_id.clone(),
        };

        if let Some(first_kept_entry_id) = first_kept_entry_id {
            manager.trim_entries_before(&first_kept_entry_id)?;
        }

        Ok(manager)
    }

    pub async fn append_entry(&mut self, entry: SessionEntry) -> anyhow::Result<()> {
        let line = serde_json::to_string(&entry)?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.session_file)
            .await?;

        file.write_all(format!("{}\n", line).as_bytes()).await?;
        if let SessionEntry::Compaction {
            first_kept_entry_id,
            ..
        } = &entry
        {
            self.first_kept_entry_id = Some(first_kept_entry_id.clone());
        }
        self.leaf_id = Some(entry.id().to_string());
        self.by_id.insert(entry.id().to_string(), entry.clone());
        self.entries.push(entry);
        Ok(())
    }

    pub async fn append_message(&mut self, message: Message) -> anyhow::Result<String> {
        let entry_id = Uuid::new_v4().to_string();
        let entry = SessionEntry::Message {
            id: entry_id.clone(),
            parent_id: self.leaf_id.clone(),
            timestamp: chrono::Utc::now().to_rfc3339(),
            message,
        };
        self.append_entry(entry).await?;
        Ok(entry_id)
    }

    pub fn build_context_messages(&self) -> Vec<Message> {
        if let Some(first_kept_entry_id) = self.first_kept_entry_id.as_deref() {
            return self.build_compacted_context(first_kept_entry_id);
        }

        let mut messages = Vec::new();

        // Trace leaf back to root
        let mut path_entries = Vec::new();
        let mut curr_id = self.leaf_id.as_deref();

        while let Some(id) = curr_id {
            if let Some(entry) = self.by_id.get(id) {
                path_entries.push(entry);
                curr_id = entry.parent_id();
            } else {
                break;
            }
        }

        path_entries.reverse();

        for entry in path_entries {
            match entry {
                SessionEntry::Message { message, .. } => {
                    messages.push(message.clone());
                }
                SessionEntry::CustomMessage { content, .. } => {
                    messages.push(Message::user(content.clone()));
                }
                SessionEntry::Compaction { summary, .. } => {
                    messages.push(Message::system(format!(
                        "[Compaction Summary]: {}",
                        summary
                    )));
                }
                SessionEntry::BranchSummary { summary, .. } => {
                    messages.push(Message::system(format!("[Branch Summary]: {}", summary)));
                }
                _ => {}
            }
        }

        messages
    }

    fn build_compacted_context(&self, first_kept_entry_id: &str) -> Vec<Message> {
        let mut messages = Vec::new();
        let Some(first_kept_index) = self
            .entries
            .iter()
            .position(|entry| entry.id() == first_kept_entry_id)
        else {
            return messages;
        };

        if let Some(summary) = self.entries.iter().rev().find_map(|entry| match entry {
            SessionEntry::Compaction { summary, .. } => Some(summary),
            _ => None,
        }) {
            messages.push(Message::system(format!(
                "[Compaction Summary]: {}",
                summary
            )));
        }

        for entry in &self.entries[first_kept_index..] {
            Self::push_entry_message(&mut messages, entry);
        }

        messages
    }

    fn push_entry_message(messages: &mut Vec<Message>, entry: &SessionEntry) {
        match entry {
            SessionEntry::Message { message, .. } => messages.push(message.clone()),
            SessionEntry::CustomMessage { content, .. } => {
                messages.push(Message::user(content.clone()));
            }
            SessionEntry::BranchSummary { summary, .. } => {
                messages.push(Message::system(format!("[Branch Summary]: {}", summary)));
            }
            SessionEntry::Compaction { .. }
            | SessionEntry::ModelChange { .. }
            | SessionEntry::ThinkingLevelChange { .. }
            | SessionEntry::Custom { .. } => {}
        }
    }

    pub fn first_entry_id_for_recent_tokens(&self, max_tokens: usize) -> Option<String> {
        let mut estimated_tokens = 0;
        let mut first_kept_entry_id = None;

        for entry in self.entries.iter().rev() {
            let message = match entry {
                SessionEntry::Message { message, .. } => message,
                _ => continue,
            };

            first_kept_entry_id = Some(entry.id().to_string());
            estimated_tokens += message.text().len().div_ceil(4);
            if estimated_tokens >= max_tokens {
                break;
            }
        }

        first_kept_entry_id
    }

    pub fn trim_entries_before(&mut self, first_kept_entry_id: &str) -> anyhow::Result<usize> {
        let first_kept_index = self
            .entries
            .iter()
            .position(|entry| entry.id() == first_kept_entry_id)
            .ok_or_else(|| {
                anyhow::anyhow!(
                    "Cannot trim session: first kept entry '{}' was not found",
                    first_kept_entry_id
                )
            })?;

        let removed_entries: Vec<_> = self.entries.drain(..first_kept_index).collect();
        for entry in &removed_entries {
            self.by_id.remove(entry.id());
        }
        self.first_kept_entry_id = Some(first_kept_entry_id.to_string());

        Ok(removed_entries.len())
    }

    pub fn entry_count(&self) -> usize {
        self.entries.len()
    }

    pub fn session_file(&self) -> &Path {
        &self.session_file
    }

    pub fn session_id(&self) -> &str {
        &self.header.id
    }

    pub async fn save(&self) -> anyhow::Result<()> {
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.session_file)
            .await?;
        file.sync_all().await?;
        Ok(())
    }
}
