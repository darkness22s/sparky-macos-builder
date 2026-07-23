use sparky_prompt::PromptBuilder;

#[tokio::test]
async fn loads_supported_context_and_skips_gitignored_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join(".codex")).unwrap();
    std::fs::create_dir_all(root.join(".sparky/nested")).unwrap();
    std::fs::create_dir_all(root.join(".sparky/skills")).unwrap();
    std::fs::create_dir_all(root.join("ignored/.sparky")).unwrap();
    std::fs::write(
        root.join(".gitignore"),
        ".sparky/ignored.md\n.sparky/skills/ignored.md\nignored/\n",
    )
    .unwrap();
    std::fs::write(root.join(".cursorrules"), "cursor rules").unwrap();
    std::fs::write(root.join(".claude.md"), "claude rules").unwrap();
    std::fs::write(root.join(".codex/instructions.md"), "codex rules").unwrap();
    std::fs::write(root.join(".sparky/nested/rules.md"), "sparky rules").unwrap();
    std::fs::write(root.join(".sparky/ignored.md"), "ignored context").unwrap();
    std::fs::write(root.join(".sparky/skills/visible.md"), "visible skill").unwrap();
    std::fs::write(root.join(".sparky/skills/ignored.md"), "ignored skill").unwrap();
    std::fs::write(root.join("ignored/.sparky/no.md"), "ignored tree").unwrap();

    let builder = PromptBuilder::new(root.to_string_lossy());
    let context = builder.load_context_files().await;
    let context_paths: Vec<_> = context.iter().map(|file| file.path.as_str()).collect();
    assert!(context_paths.contains(&".cursorrules"));
    assert!(context_paths.contains(&".claude.md"));
    assert!(context_paths.contains(&".codex/instructions.md"));
    assert!(context_paths.contains(&".sparky/nested/rules.md"));
    assert!(!context_paths.contains(&".sparky/ignored.md"));
    assert!(!context_paths
        .iter()
        .any(|path| path.starts_with("ignored/")));

    let skills = builder.load_skills().await;
    assert_eq!(skills.len(), 1);
    assert_eq!(skills[0].name, "visible");
    assert_eq!(skills[0].content, "visible skill");
}
