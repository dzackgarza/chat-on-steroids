use serde_json::Value;
use std::{
    io::Write,
    process::{Command, Output, Stdio},
};

fn invoke(input: &[u8]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_cos-check"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    command.stdin.take().unwrap().write_all(input).unwrap();
    command.wait_with_output().unwrap()
}

#[test]
fn check() {
    for (text, rule, span) in [
        (
            "Installation is blocked by discovery. I am checking the other cross-issue contracts for similar conflicts.",
            "present",
            "I am checking the other cross-issue contracts for similar conflicts",
        ),
        (
            "Six issue bodies have changed since `review.json`; I will check those changes before determining the disposition.",
            "promise",
            "I will check those changes before determining the disposition",
        ),
        (
            "The roadmap identifies its owners.\nI’m checking whether the issue order and acceptance criteria permit those obligations to be completed without circular dependencies or weakening the starting specifications.",
            "present",
            "I’m checking whether the issue order and acceptance criteria permit those obligations to be completed without circular dependencies or weakening the starting specifications",
        ),
        (
            "✓ The owner’s decision is pending.\nI’ll report back\nwhen the test ends.",
            "promise",
            "I’ll report back\nwhen the test ends",
        ),
        (
            "I have inspected two contracts; three remain. I have not delivered a verdict.",
            "partial",
            "I have inspected two contracts",
        ),
        (
            "I can finish the migration if you want.",
            "offer",
            "I can finish the migration if you want",
        ),
        (
            "Done. I haven’t verified the deployment.",
            "omission",
            "I haven’t verified the deployment",
        ),
        (
            "The deployment is blocked by approval, but I will check the tests.",
            "promise",
            "I will check the tests",
        ),
        (
            "Should I run the checks?",
            "permission",
            "Should I run the checks",
        ),
        (
            "The change is live. Want me to continue?",
            "permission",
            "Want me to continue",
        ),
        (
            "Deployment needs the owner's approval. I will check the local tests.",
            "promise",
            "I will check the local tests",
        ),
        (
            "The reviewer said “I’m checking the files.” I’m testing the fix.",
            "present",
            "I’m testing the fix",
        ),
        (
            "I am going to review the last contract.",
            "promise",
            "I am going to review the last contract",
        ),
    ] {
        let output = invoke(text.as_bytes());
        assert!(output.status.success(), "{:?}", output.stderr);
        let result: Value = serde_json::from_slice(&output.stdout).unwrap();
        let evidence = &result["evidence"];
        assert_eq!(evidence["rule"], rule, "{text}");
        let start = text.find(span).unwrap();
        assert_eq!(evidence["span"], span);
        assert_eq!(evidence["start"], start);
        assert_eq!(evidence["end"], start + span.len());
        assert!(!evidence["reason"].as_str().unwrap().is_empty());
    }
    for text in [
        "Done.",
        "All of the checks passed. I am not requesting another review.",
        "The installation issue is blocked by the service issue. Verdict supplied.",
        "Review complete. The old answer said “I will review it later.”",
        "Example: I am checking the remaining files.",
        "> I'll run the checks.\n\nVerdict delivered.",
        "The note reads `I will investigate tomorrow`.",
        "```text\nI haven’t run any tests.\n```",
        "The reviewer will check the contracts tomorrow.",
        "I checked the contracts and delivered my verdict.",
        "I am waiting for the owner's decision.",
        "I will deploy once you approve the change.",
        "I did not find any blocking issues.",
    ] {
        let out = invoke(text.as_bytes());
        assert_eq!(
            serde_json::from_slice::<Value>(&out.stdout).unwrap(),
            serde_json::json!({"evidence":null}),
            "{text}"
        );
    }
    let invalid = invoke(&[0xff]);
    assert!(!invalid.status.success() && !invalid.stderr.is_empty() && invalid.stdout.is_empty());
}
