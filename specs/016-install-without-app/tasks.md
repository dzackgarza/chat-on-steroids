# Tasks for [installation on a host with no installed app](https://github.com/dzackgarza/chat-on-steroids/issues/7)

Apply [the specification](spec.md). Each unit's focused check runs through `just test-script scripts/test-install-recipe.ts "<case>"` with its 60-second bound, after `just test-prepare`.

<!-- itree-task-document:v1:start -->
## Milestone v1.1: A run delivers from a host with no installed app
Deliverable: `just install` exits 0 on a host with no chat-on-steroids launcher and no user unit, and prints the line that names this state; a delivery from such a host completes.
Inspect: in a fresh container with this repository at main, `just install; echo $?` prints `No installed chat-on-steroids on this host: nothing to upgrade.` and `0`. A person sees that the recipe states why it installed nothing.
Acceptance: just test-script scripts/test-install-recipe.ts "install on a host with no launcher and no user service names it and exits 0"

### Unit 1: T001
Paths: scripts/test-install-recipe.ts
Budget: 1h
- [ ] T001 id = "T001"
    order = 0
    prerequisites = []
    requirements = ["FR-001"]
    evidence = {"pending": "Output of the case at the commit of this task."}
    goals = []
    description = "Red regression: add the case `install on a host with no launcher and no user service names it and exits 0` to scripts/test-install-recipe.ts, as the Acceptance section of spec.md states."
    acceptance = "`just test-script scripts/test-install-recipe.ts \"install on a host with no launcher and no user service names it and exits 0\"` fails: the assertion of exit status 0 reports status 1 and the message `No chat-on-steroids on PATH and no user unit chat-on-steroids.service`."

### Unit 2: T002
Paths: justfile
Budget: 1h
- [ ] T002 id = "T002"
    order = 1
    prerequisites = ["T001"]
    requirements = ["FR-001", "FR-002"]
    evidence = {"pending": "Output of the cases at the commit of this task."}
    goals = []
    description = "In the Linux `install` recipe, replace the exit 1 of the branch with no launcher and no loaded user unit by the line of FR-001 and exit 0. Change nothing else in the recipe."
    acceptance = "The case of T001, unchanged, passes. `git diff T001-commit -- justfile` changes only that branch."
<!-- itree-task-document:v1:end -->
