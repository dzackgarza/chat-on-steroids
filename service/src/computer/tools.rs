use super::{Batch, Capture, Control, Outcome, Rect, Route, Shot, Subject, Window};
use crate::mcp::{Core, attribution, reply};
use anyhow::{Result, bail, ensure};
use rmcp::{
    RoleServer,
    handler::server::wrapper::Parameters,
    model::{CallToolResult, ContentBlock},
    service::RequestContext,
    tool, tool_router,
};
use schemars::{JsonSchema, Schema, SchemaGenerator, json_schema};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{borrow::Cow, time::Duration};

const LINE_CHARS: usize = 16_000;
const OUTPUT_CHARS: usize = 64_000;

#[derive(Clone, Copy, Deserialize)]
#[serde(try_from = "i64")]
pub(super) struct Int<const MIN: i64, const MAX: i64>(pub i64);

impl<const MIN: i64, const MAX: i64> TryFrom<i64> for Int<MIN, MAX> {
    type Error = String;
    fn try_from(value: i64) -> Result<Self, String> {
        if (MIN..=MAX).contains(&value) {
            Ok(Self(value))
        } else {
            Err(format!("expected an integer from {MIN} to {MAX}"))
        }
    }
}

impl<const MIN: i64, const MAX: i64> JsonSchema for Int<MIN, MAX> {
    fn inline_schema() -> bool {
        true
    }
    fn schema_name() -> Cow<'static, str> {
        format!("Int_{MIN}_{MAX}").into()
    }
    fn json_schema(_: &mut SchemaGenerator) -> Schema {
        json_schema!({"type": "integer", "minimum": MIN, "maximum": MAX})
    }
}

#[derive(Deserialize)]
#[serde(try_from = "String")]
pub(super) struct Text<const MIN: usize, const MAX: usize>(pub String);

impl<const MIN: usize, const MAX: usize> TryFrom<String> for Text<MIN, MAX> {
    type Error = String;
    fn try_from(value: String) -> Result<Self, String> {
        if (MIN..=MAX).contains(&value.chars().count()) {
            Ok(Self(value))
        } else {
            Err(format!("expected {MIN} to {MAX} characters"))
        }
    }
}

impl<const MIN: usize, const MAX: usize> JsonSchema for Text<MIN, MAX> {
    fn inline_schema() -> bool {
        true
    }
    fn schema_name() -> Cow<'static, str> {
        format!("Text_{MIN}_{MAX}").into()
    }
    fn json_schema(_: &mut SchemaGenerator) -> Schema {
        json_schema!({"type": "string", "minLength": MIN, "maxLength": MAX})
    }
}

#[derive(Deserialize)]
#[serde(try_from = "Vec<T>")]
pub(super) struct List<T, const MIN: usize, const MAX: usize>(pub Vec<T>);

impl<T, const MIN: usize, const MAX: usize> TryFrom<Vec<T>> for List<T, MIN, MAX> {
    type Error = String;
    fn try_from(value: Vec<T>) -> Result<Self, String> {
        if (MIN..=MAX).contains(&value.len()) {
            Ok(Self(value))
        } else {
            Err(format!("expected {MIN} to {MAX} items"))
        }
    }
}

impl<T: JsonSchema, const MIN: usize, const MAX: usize> JsonSchema for List<T, MIN, MAX> {
    fn inline_schema() -> bool {
        true
    }
    fn schema_name() -> Cow<'static, str> {
        format!("List_{}_{MIN}_{MAX}", T::schema_name()).into()
    }
    fn json_schema(generator: &mut SchemaGenerator) -> Schema {
        json_schema!({
            "type": "array",
            "items": generator.subschema_for::<T>(),
            "minItems": MIN,
            "maxItems": MAX
        })
    }
}

type Coordinate = Int<-100_000, 100_000>;
type WindowId = Int<1, 4_294_967_295>;
type Reference = Text<1, 64>;
type Width = Int<320, { super::MAX_WIDTH }>;
type Amount = Int<-10_000, 10_000>;
type Pause = Int<0, 10_000>;

pub(super) fn millis<const MIN: i64, const MAX: i64>(
    value: Option<Int<MIN, MAX>>,
    default: u64,
) -> Duration {
    Duration::from_millis(value.map_or(default, |value| value.0.unsigned_abs()))
}

#[derive(Clone, Copy, Default, Deserialize, JsonSchema, Serialize)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub(super) enum Button {
    #[default]
    Left,
    Right,
    Middle,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
pub(super) struct Point {
    pub x: Coordinate,
    pub y: Coordinate,
}

#[derive(Deserialize, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Action {
    #[schemars(description = "Click a control by ref from observe.")]
    ClickRef {
        #[serde(rename = "ref")]
        reference: Reference,
    },
    #[schemars(description = "Set a text control’s value directly by ref.")]
    SetValue {
        #[serde(rename = "ref")]
        reference: Reference,
        text: Text<0, 20_000>,
    },
    #[schemars(description = "Click at image coordinates.")]
    Click {
        x: Coordinate,
        y: Coordinate,
        #[serde(default)]
        button: Button,
    },
    #[schemars(description = "Double-click at image coordinates.")]
    DoubleClick {
        x: Coordinate,
        y: Coordinate,
        #[serde(default)]
        button: Button,
    },
    #[schemars(description = "Move the pointer.")]
    Move { x: Coordinate, y: Coordinate },
    #[schemars(description = "Press, follow the path, release.")]
    Drag {
        path: List<Point, 2, 64>,
        #[serde(default)]
        button: Button,
    },
    #[schemars(description = "Scroll at a point.")]
    Scroll {
        x: Coordinate,
        y: Coordinate,
        scroll_x: Option<Amount>,
        scroll_y: Option<Amount>,
    },
    #[schemars(description = "Type text into whatever has focus.")]
    Type { text: Text<0, 4_000> },
    #[schemars(description = "Press keys together, e.g. [\"ctrl\",\"s\"].")]
    Keypress { keys: List<Text<0, 20>, 1, 6> },
    #[schemars(description = "Bring a window to the front.")]
    Focus { window: WindowId },
    #[schemars(description = "Pause.")]
    Wait { ms: Option<Pause> },
    #[schemars(description = "Return the clipboard text.")]
    ReadClipboard {},
    #[schemars(description = "Replace the clipboard text; pair with keypress ctrl+v to paste.")]
    WriteClipboard { text: Text<0, 100_000> },
}

impl Action {
    pub(super) fn name(&self) -> &'static str {
        match self {
            Self::ClickRef { .. } => "click_ref",
            Self::SetValue { .. } => "set_value",
            Self::Click { .. } => "click",
            Self::DoubleClick { .. } => "double_click",
            Self::Move { .. } => "move",
            Self::Drag { .. } => "drag",
            Self::Scroll { .. } => "scroll",
            Self::Type { .. } => "type",
            Self::Keypress { .. } => "keypress",
            Self::Focus { .. } => "focus",
            Self::Wait { .. } => "wait",
            Self::ReadClipboard {} => "read_clipboard",
            Self::WriteClipboard { .. } => "write_clipboard",
        }
    }

    fn capability(&self) -> Option<&'static str> {
        match self {
            Self::Wait { .. } => None,
            Self::ReadClipboard {} => Some("clipboardRead"),
            Self::WriteClipboard { .. } => Some("clipboardWrite"),
            _ => Some("control"),
        }
    }
}

#[derive(Clone, Copy, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub(super) enum Until {
    Foreground,
    WindowExists,
    WindowClosed,
    UiAppears,
    UiDisappears,
}

impl Until {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Foreground => "foreground",
            Self::WindowExists => "window_exists",
            Self::WindowClosed => "window_closed",
            Self::UiAppears => "ui_appears",
            Self::UiDisappears => "ui_disappears",
        }
    }
}

#[derive(Clone, Copy, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
enum When {
    OnChange,
    Always,
    Never,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
pub(super) struct Verify {
    pub until: Until,
    pub window: Option<WindowId>,
    #[serde(rename = "match")]
    pub pattern: Option<Text<1, 300>>,
    pub role: Option<Text<1, 100>>,
    pub timeout_ms: Option<Pause>,
    capture: Option<When>,
}

#[derive(Clone, Copy, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
struct Crop {
    x: Int<0, 100_000>,
    y: Int<0, 100_000>,
    width: Int<1, 100_000>,
    height: Int<1, 100_000>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Computer {
    #[serde(rename = "workstream_id")]
    workstream_id: String,
    actions: List<Action, 1, 20>,
    #[schemars(description = "Required for coordinate actions or captureCrop.")]
    frame_id: Option<Int<1, { i64::MAX }>>,
    verify: Option<Verify>,
    #[schemars(description = "Return a fresh screenshot after the actions. Default false.")]
    capture_after: Option<bool>,
    #[schemars(description = "Result capture: this window.")]
    capture_window: Option<WindowId>,
    #[schemars(description = "Result capture: all monitors.")]
    capture_full: Option<bool>,
    #[schemars(description = "Result capture width. Default 1280.")]
    capture_max_width: Option<Width>,
    #[schemars(description = "Result crop in the input frame.")]
    capture_crop: Option<Crop>,
}

impl Computer {
    fn captures(&self) -> bool {
        self.capture_after == Some(true)
            || self
                .verify
                .as_ref()
                .and_then(|verify| verify.capture)
                .is_some_and(|when| when != When::Never)
    }

    fn capabilities(&self) -> Vec<&'static str> {
        let screen = (self.verify.is_some() || self.captures()).then_some("screen");
        self.actions
            .0
            .iter()
            .filter_map(Action::capability)
            .chain(screen)
            .collect()
    }

    fn check(&self) -> Result<()> {
        if let Some(verify) = &self.verify {
            let until = verify.until;
            let foreground = until == Until::Foreground;
            let ui = matches!(until, Until::UiAppears | Until::UiDisappears);
            ensure!(
                !foreground || verify.window.is_some(),
                "INVALID_ARGUMENTS: verify.window: foreground verification requires window"
            );
            ensure!(
                foreground || verify.pattern.is_some(),
                "INVALID_ARGUMENTS: verify.match: {} verification requires match",
                until.name()
            );
            ensure!(
                ui || verify.role.is_none(),
                "INVALID_ARGUMENTS: verify.role: role is only used by UI verification"
            );
            ensure!(
                ui || foreground || verify.window.is_none(),
                "INVALID_ARGUMENTS: verify.window: window is only used by foreground or UI verification"
            );
            ensure!(
                !foreground || verify.pattern.is_none(),
                "INVALID_ARGUMENTS: verify.match: match is not used by foreground verification"
            );
        }
        if !self.captures() {
            for (field, supplied) in [
                ("captureWindow", self.capture_window.is_some()),
                ("captureFull", self.capture_full.is_some()),
                ("captureMaxWidth", self.capture_max_width.is_some()),
                ("captureCrop", self.capture_crop.is_some()),
            ] {
                ensure!(
                    !supplied,
                    "INVALID_ARGUMENTS: {field}: {field} requires captureAfter=true or verify.capture"
                );
            }
            return Ok(());
        }
        ensure!(
            self.capture_crop.is_none() || self.frame_id.is_some(),
            "INVALID_ARGUMENTS: frameId: frameId is required with captureCrop"
        );
        let subjects = [
            self.capture_window.is_some(),
            self.capture_full == Some(true),
            self.capture_crop.is_some(),
        ];
        ensure!(
            subjects.into_iter().filter(|chosen| *chosen).count() <= 1,
            "INVALID_ARGUMENTS: captureAfter: captureWindow, captureFull=true, and captureCrop are mutually exclusive capture targets"
        );
        Ok(())
    }

    fn batch(self, private: bool) -> Batch {
        let subject = if let Some(window) = self.capture_window {
            Subject::Window(window.0)
        } else if self.capture_full == Some(true) {
            Subject::Desktop
        } else if let Some(crop) = self.capture_crop {
            Subject::Crop(Rect {
                x: crop.x.0,
                y: crop.y.0,
                width: crop.width.0,
                height: crop.height.0,
            })
        } else if private {
            Subject::Active
        } else {
            Subject::Primary
        };
        Batch {
            capture: self.captures().then_some(Capture {
                subject,
                max_width: self.capture_max_width.map(|width| width.0),
            }),
            actions: self.actions.0,
            frame: self.frame_id.map(|id| id.0.unsigned_abs()),
            verify: self.verify,
        }
    }
}

#[derive(Clone, Copy, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum What {
    Active,
    Windows,
    Window,
    Ui,
}

impl What {
    fn name(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Windows => "windows",
            Self::Window => "window",
            Self::Ui => "ui",
        }
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Observe {
    workstream_id: String,
    #[schemars(
        description = "Default active: the foreground window, its screenshot and its controls."
    )]
    what: Option<What>,
    #[schemars(description = "Window id for what=window or what=ui.")]
    window: Option<WindowId>,
    #[serde(rename = "match")]
    #[schemars(description = "Filter: title/process for windows, control name/automation id for ui.")]
    pattern: Option<Text<0, 300>>,
    #[schemars(description = "Wait until a window with this title substring exists.")]
    wait_for: Option<Text<1, 300>>,
    #[schemars(description = "With wait_for. Default 10000.")]
    timeout_ms: Option<Int<0, 60_000>>,
    #[schemars(description = "Include a picture. Default true for active and window.")]
    screenshot: Option<bool>,
    #[schemars(description = "Screenshot width. Default 1280.")]
    max_width: Option<Width>,
    #[schemars(description = "Maximum controls or windows returned. Default 60; 30 for what=ui with match.")]
    max_elements: Option<Int<1, 100>>,
}

impl Observe {
    fn what(&self) -> What {
        self.what.unwrap_or(if self.wait_for.is_some() {
            What::Window
        } else {
            What::Active
        })
    }

    fn check(&self) -> Result<()> {
        let what = self.what();
        let lists = matches!(what, What::Windows | What::Ui);
        ensure!(
            self.timeout_ms.is_none() || self.wait_for.is_some(),
            "INVALID_ARGUMENTS: timeout_ms: timeout_ms requires wait_for"
        );
        ensure!(
            self.window.is_none() || self.wait_for.is_none(),
            "INVALID_ARGUMENTS: window: window cannot be combined with wait_for, which selects the window"
        );
        ensure!(
            self.window.is_none() || matches!(what, What::Window | What::Ui),
            "INVALID_ARGUMENTS: window: window is not used with what={}",
            what.name()
        );
        ensure!(
            self.pattern.is_none() || lists,
            "INVALID_ARGUMENTS: match: match is only used with what=windows or what=ui"
        );
        ensure!(
            !lists || self.screenshot != Some(true),
            "INVALID_ARGUMENTS: screenshot: screenshot=true is not used with what={}",
            what.name()
        );
        ensure!(
            self.max_width.is_none() || (!lists && self.screenshot != Some(false)),
            "INVALID_ARGUMENTS: max_width: max_width requires a screenshot-producing observation"
        );
        Ok(())
    }
}

fn answer(text: String, shot: Option<Shot>) -> CallToolResult {
    let mut content = vec![ContentBlock::text(text)];
    if let Some(shot) = shot {
        content.push(ContentBlock::image(shot.data, "image/png"));
    }
    CallToolResult::success(content)
}

fn frame_line(shot: &Shot) -> String {
    let frame = &shot.frame;
    format!(
        "frame: {0}  {1}x{2} — pass frameId {0} with any coordinates you read off it",
        frame.id, frame.width, frame.height
    )
}

fn describe(window: &Window) -> String {
    format!(
        "window: {}\nprocess: {}\ntitle: {}\nbounds: {}\nstate: {}",
        window.id, window.process, window.title, window.bounds, window.state
    )
}

impl Control {
    fn line(&self, separator: &str, bounds: bool) -> String {
        let element = &self.element;
        let mut line = format!(
            "{}{separator}{} {}",
            self.reference,
            element.role,
            json!(element.name)
        );
        if !element.automation_id.is_empty() {
            line += &format!(" id={}", json!(element.automation_id));
        }
        if bounds {
            line += &format!(" desktop={}", element.bounds);
        }
        if let Some(center) = self.center {
            line += &format!(" image_center={},{}", center.x, center.y);
        }
        if !element.enabled {
            line += " disabled";
        }
        if element.offscreen {
            line += " offscreen";
        }
        line
    }
}

impl Core {
    async fn look(&self, input: Observe) -> Result<CallToolResult> {
        let desktop = &self.app.computer;
        let what = input.what();
        let mut target = input.window.map(|id| id.0);
        let mut note = String::new();
        if let Some(title) = &input.wait_for {
            let found = desktop
                .wait_for(&title.0, millis(input.timeout_ms, 10_000))
                .await?;
            target = Some(found.id);
            note = format!(
                "Found \"{}\" ({}) as window {}.\n\n",
                found.title, found.process, found.id
            );
        }
        let say = |body: String| answer(format!("{note}{body}"), None);
        let limit = input.max_elements.map(|limit| limit.0);
        let pattern = input.pattern.map(|text| text.0).unwrap_or_default();
        if what == What::Windows {
            let listed = desktop.windows().await?;
            let needle = pattern.to_lowercase();
            let matching: Vec<_> = listed
                .windows
                .iter()
                .filter(|window| window.named(&needle))
                .collect();
            if matching.is_empty() {
                return Ok(say("No visible windows match.".to_owned()));
            }
            let mut lines = vec![
                format!("Desktop {}x{}", listed.screen.width, listed.screen.height),
                "id  program  position  size  state  title".to_owned(),
            ];
            let shown = matching.len().min(limit.unwrap_or(60) as usize);
            lines.extend(matching[..shown].iter().map(|window| {
                let Rect {
                    x,
                    y,
                    width,
                    height,
                } = window.bounds;
                format!(
                    "{}  {}  {x},{y}  {width}x{height}  {}  {}",
                    window.id, window.process, window.state, window.title
                )
            }));
            if shown < matching.len() {
                lines.push(format!(
                    "… showing {shown} of {} matching windows; narrow match or raise max_elements",
                    matching.len()
                ));
            }
            return Ok(say(lines.join("\n")));
        }
        if what == What::Ui && !pattern.is_empty() {
            let found = desktop.find(target, &pattern, limit.unwrap_or(30)).await?;
            if found.controls.is_empty() {
                return Ok(say(format!(
                    "No controls in window {} match \"{pattern}\".",
                    found.window
                )));
            }
            let mut lines = vec![
                format!("window: {}", found.window),
                format!("snapshot: {}", found.snapshot),
            ];
            lines.extend(
                found
                    .controls
                    .iter()
                    .enumerate()
                    .map(|(index, control)| format!("{}. {}", index + 1, control.line(" ", true))),
            );
            return Ok(say(lines.join("\n")));
        }
        if what == What::Active && target.is_none() && input.screenshot == Some(false) {
            let active = desktop.active().await?;
            return Ok(say(active.window.as_ref().map_or_else(
                || {
                    format!(
                        "Desktop {}x{}\nNo foreground window.",
                        active.screen.width, active.screen.height
                    )
                },
                describe,
            )));
        }
        let wants = what != What::Ui && input.screenshot != Some(false);
        let width = input.max_width.map(|width| width.0);
        let state = match desktop
            .state(target, wants, width, limit.unwrap_or(60))
            .await
        {
            Err(error)
                if target.is_none() && error.to_string().starts_with("WINDOW_NOT_FOUND:") =>
            {
                let shot = desktop.primary(width).await?;
                let text = format!(
                    "{note}No foreground window, so this is the whole primary monitor.\n{}",
                    frame_line(&shot)
                );
                return Ok(answer(text, Some(shot)));
            }
            state => state?,
        };
        let window = &state.window;
        let mut lines = vec![
            format!(
                "window: {}  {}  {}  {}",
                window.id, window.process, window.state, window.title
            ),
            format!("bounds: {}", window.bounds),
            format!("snapshot: {}", state.snapshot),
        ];
        if let Some(shot) = &state.shot {
            lines.push(frame_line(shot));
            if shot.frame.capture_mode == super::CaptureMode::ScreenFallback {
                lines.push("note: background window capture was unavailable, so these are visible screen pixels and may show something covering the target.".to_owned());
            }
        }
        if state.controls.is_empty() {
            lines.push("controls: none exposed by Windows UI Automation".to_owned());
        } else {
            lines.push("controls:".to_owned());
            lines.extend(
                state
                    .controls
                    .iter()
                    .map(|control| control.line("  ", false)),
            );
        }
        Ok(answer(format!("{note}{}", lines.join("\n")), state.shot))
    }

    async fn drive(&self, input: Computer, private: bool) -> Result<CallToolResult> {
        let names: Vec<_> = input.actions.0.iter().map(Action::name).collect();
        let until = input.verify.as_ref().map(|verify| verify.until);
        let outcome = self.app.computer.perform(input.batch(private)).await?;
        let mut text = format!(
            "Done {}/{} via {}: {}. {}",
            outcome.completed,
            names.len(),
            outcome.route(),
            names.join(", "),
            outcome.pointer()
        );
        for line in clipboard_lines(&outcome.clipboard) {
            text += &format!("\n{line}");
        }
        if let (Some(until), Some(verified)) = (until, &outcome.verified) {
            text += &format!(
                "\nVerified {} in {} ms: {}.",
                until.name(),
                verified.elapsed.as_millis(),
                verified.detail
            );
        }
        if let Some(shot) = &outcome.shot {
            text += &format!(
                "\nCaptured frame {}, {}x{}. Use this frame for the next coordinates.",
                shot.frame.id, shot.frame.width, shot.frame.height
            );
        }
        Ok(answer(text, outcome.shot))
    }
}

impl Outcome {
    fn route(&self) -> String {
        let mut names: Vec<&str> = Vec::new();
        for route in &self.routes {
            let name = match route {
                Route::Uia => "uia",
                Route::Sendinput => "sendinput",
                Route::Focus => "focus",
                Route::Local => "local",
            };
            if !names.contains(&name) {
                names.push(name);
            }
        }
        names.join("+")
    }

    fn pointer(&self) -> String {
        let Some(screen) = self.cursor else {
            return "Pointer position was not queried because this batch used only local wait/clipboard actions.".to_owned();
        };
        let Some(frame) = &self.frame else {
            return format!(
                "Pointer desktop: {},{}. No screenshot frame is active.",
                screen.x, screen.y
            );
        };
        let image = frame.to_image(screen);
        format!(
            "Pointer image: {},{} (frame {}, {}x{}); desktop: {},{}.",
            image.x, image.y, frame.id, frame.width, frame.height, screen.x, screen.y
        )
    }
}

fn clipboard_lines(reads: &[String]) -> Vec<String> {
    let mut budget = OUTPUT_CHARS;
    let mut lines = Vec::new();
    for (index, text) in reads.iter().enumerate() {
        if budget == 0 {
            lines.push(format!(
                "… {} more clipboard read(s) omitted by the output cap",
                reads.len() - index
            ));
            break;
        }
        let label = format!("Clipboard read {}: ", index + 1);
        let rendered = if text.is_empty() {
            "(empty)".to_owned()
        } else {
            json!(text).to_string()
        };
        let cap = budget.saturating_sub(label.len() + 80).min(LINE_CHARS);
        let payload = if rendered.chars().count() <= cap {
            rendered
        } else {
            format!(
                "{}… [truncated; {} chars original]",
                rendered.chars().take(cap).collect::<String>(),
                text.chars().count()
            )
        };
        let line: String = format!("{label}{payload}").chars().take(budget).collect();
        budget = budget.saturating_sub(line.chars().count() + 1);
        lines.push(line);
    }
    lines
}

#[tool_router(router = desktop_tools, vis = "pub(crate)")]
impl Core {
    #[tool(
        title = "Look at the desktop",
        description = "Look at Windows without touching it. With no arguments, returns the foreground window, its picture and snapshot-scoped UI controls. what=windows lists windows; what=window inspects one; what=ui returns controls; wait_for waits for a title. Pass refs to computer click_ref/set_value and screenshot frameId with pixel coordinates. Window capture never focuses; a labeled visible-screen fallback may be occluded.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = true
        )
    )]
    async fn observe(
        &self,
        Parameters(input): Parameters<Observe>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        reply(
            async {
                let (claim, _) = self.acting_owner(&input.workstream_id, &["screen"])?;
                attribution(&context).identify(&claim);
                input.check()?;
                self.until_stopped(self.look(input)).await
            }
            .await,
        )
    }

    #[tool(
        title = "Control mouse and keyboard",
        description = "Run ordered desktop actions. Prefer refs from observe; pixels require frameId and target geometry is rechecked. verify waits for a postcondition. Capture and clipboard steps stay in the batch.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = true
        )
    )]
    async fn computer(
        &self,
        Parameters(input): Parameters<Computer>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        reply(
            async {
                let (claim, config) =
                    self.acting_owner(&input.workstream_id, &input.capabilities())?;
                attribution(&context).identify(&claim);
                input.check()?;
                self.until_stopped(self.drive(input, config.privacy_screenshots()))
                    .await
            }
            .await,
        )
    }
}

impl Core {
    async fn until_stopped(
        &self,
        work: impl Future<Output = Result<CallToolResult>>,
    ) -> Result<CallToolResult> {
        tokio::select! {
            result = work => result,
            _ = self.stop.cancelled() => {
                bail!("The desktop helper was stopped because the app is shutting down.")
            }
        }
    }
}
