# Tasks for installation on a host with no installed app [dzackgarza/chat-on-steroids#7](https://github.com/dzackgarza/chat-on-steroids/issues/7)
<!-- GENERATED FROM plan.json — DO NOT EDIT -->

- **Feature:** `016-install-without-app`
- **Workflow:** `owner-sdd`

<!-- itree-task-document:v1:start -->
## Milestone v1.1: Run an upgrade safely on a host with no installed app
Deliverable: A Linux user who runs just install on a host with neither a launcher nor a loaded user unit sees why there is nothing to upgrade. The command builds nothing and exits successfully. Existing installations still follow their usual upgrade path.
Inspect: After just test-prepare, run the focused case with its 60-second bound. In a fresh container run just install and check for “No installed chat-on-steroids on this host: nothing to upgrade.” and exit status 0. Compare the launcher and service branches with their prior behaviour.
Acceptance: just test-script scripts/test-install-recipe.ts "install on a host with no launcher and no user service names it and exits 0"

### Unit U01: T001
Paths: scripts/test-install-recipe.ts
Budget: 1h
Agent: standard
- [ ] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = ["FR-001"]
    evidence = {"pending": "Output of the case at the commit of this task."}
    goals = []
    description = "Red regression: add the case `install on a host with no launcher and no user service names it and exits 0` to scripts/test-install-recipe.ts, as the Acceptance section of spec.md states."
    acceptance = "`just test-script scripts/test-install-recipe.ts \"install on a host with no launcher and no user service names it and exits 0\"` fails: the assertion of exit status 0 reports status 1 and the message `No chat-on-steroids on PATH and no user unit chat-on-steroids.service`."

### Unit U02: T002
Paths: justfile
Budget: 1h
Agent: standard
- [ ] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-001", "FR-002"]
    evidence = {"pending": "Output of the cases at the commit of this task."}
    goals = []
    description = "In the Linux `install` recipe, replace the exit 1 of the branch with no launcher and no loaded user unit by the line of FR-001 and exit 0. Change nothing else in the recipe."
    acceptance = "The case of T001, unchanged, passes. `git diff T001-commit -- justfile` changes only that branch."

<!-- itree-task-document:v1:end -->
