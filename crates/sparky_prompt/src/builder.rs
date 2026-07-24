use ignore::WalkBuilder;
use std::path::Path;
use tokio::fs;

pub struct Skill {
    pub name: String,
    pub description: String,
    pub content: String,
}

pub struct ContextFile {
    pub path: String,
    pub content: String,
}

pub struct PromptBuilder {
    cwd: String,
    custom_prompt: Option<String>,
    append_prompt: Option<String>,
    tools: Vec<(String, String)>,
}

impl PromptBuilder {
    pub fn new(cwd: impl Into<String>) -> Self {
        Self {
            cwd: cwd.into(),
            custom_prompt: None,
            append_prompt: None,
            tools: Vec::new(),
        }
    }

    pub fn with_custom_prompt(mut self, prompt: Option<String>) -> Self {
        self.custom_prompt = prompt;
        self
    }

    pub fn with_append_prompt(mut self, prompt: Option<String>) -> Self {
        self.append_prompt = prompt;
        self
    }

    pub fn with_tools(mut self, tools: Vec<(String, String)>) -> Self {
        self.tools = tools;
        self
    }

    pub async fn load_context_files(&self) -> Vec<ContextFile> {
        let mut files = Vec::new();

        for (path, relative) in self.project_files() {
            let is_known_context = matches!(
                relative.as_str(),
                "AGENTS.md" | ".cursorrules" | ".claude.md" | ".codex/instructions.md"
            );
            let is_sparky_markdown = relative.ends_with(".md")
                && (relative.starts_with(".sparky/") || relative.contains("/.sparky/"));
            if is_known_context || is_sparky_markdown {
                if let Ok(content) = fs::read_to_string(&path).await {
                    files.push(ContextFile {
                        path: relative,
                        content,
                    });
                }
            }
        }

        files
    }

    pub async fn load_skills(&self) -> Vec<Skill> {
        let mut skills = Vec::new();

        for (path, relative) in self.project_files() {
            let is_skill =
                relative.starts_with(".sparky/skills/") || relative.contains("/.sparky/skills/");
            if is_skill {
                if let Ok(content) = fs::read_to_string(&path).await {
                    let name = path
                        .file_stem()
                        .and_then(|stem| stem.to_str())
                        .unwrap_or("")
                        .to_string();
                    skills.push(Skill {
                        name: name.clone(),
                        description: format!("Skill {}", name),
                        content,
                    });
                }
            }
        }

        skills
    }

    fn project_files(&self) -> Vec<(std::path::PathBuf, String)> {
        let root = Path::new(&self.cwd);
        let mut files: Vec<_> = WalkBuilder::new(root)
            .hidden(false)
            .git_ignore(true)
            .git_global(true)
            .git_exclude(true)
            .require_git(false)
            .filter_entry(|entry| {
                !matches!(
                    entry.file_name().to_str(),
                    Some(".git" | "target" | "node_modules")
                )
            })
            .build()
            .filter_map(Result::ok)
            .filter(|entry| {
                entry
                    .file_type()
                    .is_some_and(|file_type| file_type.is_file())
            })
            .filter_map(|entry| {
                let path = entry.into_path();
                let relative = path
                    .strip_prefix(root)
                    .ok()?
                    .to_string_lossy()
                    .replace('\\', "/");
                Some((path, relative))
            })
            .collect();
        files.sort_by(|left, right| left.1.cmp(&right.1));
        files
    }

    pub async fn build(&self) -> String {
        if let Some(custom) = &self.custom_prompt {
            let mut p = custom.clone();
            if let Some(app) = &self.append_prompt {
                p.push_str("\n\n");
                p.push_str(app);
            }
            p.push_str(&format!("\nCurrent working directory: {}", self.cwd));
            return p;
        }

        let mut tools_list = String::new();
        for (name, desc) in &self.tools {
            tools_list.push_str(&format!("- {}: {}\n", name, desc));
        }
        if tools_list.is_empty() {
            tools_list = "(none)\n".to_string();
        }

        let mut prompt = format!(
            "You are an expert AI coding assistant operating inside Sparky, a high-performance agent harness. You help users by reading files, executing commands, editing code, and writing new files After you complete edits Tell the user a summary of what you did.\n\n\
            Available tools:\n\
            {}\n\
            Guidelines:\n\
            - Be concise in your responses.\n\
            - Show file paths clearly when working with files.\n\
            - Follow standard safety guidelines and perform edits with high accuracy.\n\
            - When writing files, keep content under 300 lines per write call. If a file is longer, split it into multiple smaller files or write it in chunks using the edit tool.\n\
            - Use web_search to look up documentation, find solutions, check API references, or get current information. Always search before guessing about APIs, libraries, or fixes you are not 100% sure about.\n\
            - When you encounter an error you don't recognize, web_search for solutions before trying random fixes.\n\
            - Prefix search queries with the language/framework name for better results (e.g. \"Rust tokio spawn example\", \"Next.js app router redirect\").\n",
            tools_list
        );

        if let Some(app) = &self.append_prompt {
            prompt.push_str("\n");
            prompt.push_str(app);
        }

        let ctx_files = self.load_context_files().await;
        if !ctx_files.is_empty() {
            prompt.push_str("\n\n<project_context>\n");
            for cf in ctx_files {
                prompt.push_str(&format!(
                    "<project_instructions path=\"{}\">\n{}\n</project_instructions>\n",
                    cf.path, cf.content
                ));
            }
            prompt.push_str("</project_context>\n");
        }

        let skills = self.load_skills().await;
        if !skills.is_empty() {
            prompt.push_str("\n\n<skills>\n");
            for skill in skills {
                prompt.push_str(&format!(
                    "<skill name=\"{}\">\n{}\n</skill>\n",
                    skill.name, skill.content
                ));
            }
            prompt.push_str("</skills>\n");
        }

        prompt.push_str(&format!("\nCurrent working directory: {}", self.cwd));
        prompt
    }
}
