mod helper;
mod tools;

use anyhow::{Context, Result, anyhow, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use helper::{Frame, Helper, Refusal, Request, Step, Target};
use serde::{Deserialize, Serialize, de::IgnoredAny};
use serde_json::json;
use std::{
    collections::VecDeque,
    fmt,
    time::{Duration, Instant},
};
use tokio::{sync::Mutex, time::sleep};
use tools::{Action, Point, Until, Verify};

const DEFAULT_WIDTH: i64 = 1280;
const MAX_WIDTH: i64 = 2560;
const MAX_FRAMES: usize = 16;
const MAX_REFS: usize = 1000;
const CROP_FRAME: &str = "FRAME_REQUIRED: captureCrop must include the frameId returned with the screenshot its coordinates came from.";

#[derive(Clone, Copy, Deserialize, Serialize)]
struct Rect {
    x: i64,
    y: i64,
    width: i64,
    height: i64,
}

impl fmt::Display for Rect {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{},{} {}x{}", self.x, self.y, self.width, self.height)
    }
}

impl Rect {
    fn contains(&self, inner: Rect) -> bool {
        inner.x >= self.x
            && inner.y >= self.y
            && inner.x + inner.width <= self.x + self.width
            && inner.y + inner.height <= self.y + self.height
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum CaptureMode {
    Screen,
    Window,
    ScreenFallback,
}

#[derive(Deserialize)]
struct Window {
    id: i64,
    title: String,
    process: String,
    state: String,
    #[serde(flatten)]
    bounds: Rect,
}

impl Window {
    fn named(&self, needle: &str) -> bool {
        self.title.to_lowercase().contains(needle) || self.process.to_lowercase().contains(needle)
    }
}

#[derive(Deserialize)]
struct Windows {
    windows: Vec<Window>,
    screen: Rect,
}

#[derive(Deserialize)]
struct Active {
    window: Option<Window>,
    screen: Rect,
}

#[derive(Clone, Copy, Deserialize)]
struct Position {
    x: i64,
    y: i64,
}

#[derive(Deserialize)]
struct Pointer {
    cursor: Position,
}

#[derive(Deserialize)]
struct Acted {
    cursor: Position,
    routes: Vec<Route>,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Route {
    Uia,
    Sendinput,
    Focus,
    Local,
}

#[derive(Deserialize)]
struct Clipboard {
    text: String,
}

#[derive(Deserialize)]
struct Size {
    width: i64,
    height: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Image {
    region: Rect,
    image: Size,
    capture_mode: CaptureMode,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Element {
    runtime_key: String,
    name: String,
    role: String,
    automation_id: String,
    enabled: bool,
    offscreen: bool,
    bounds: Rect,
}

#[derive(Deserialize)]
struct Ui {
    #[serde(rename = "snapshotId")]
    snapshot: u32,
    elements: Vec<Element>,
}

#[derive(Deserialize)]
struct Snapshot {
    window: Window,
    #[serde(flatten)]
    ui: Ui,
    #[serde(flatten)]
    image: Option<Image>,
}

#[derive(Deserialize)]
struct Found {
    window: i64,
    #[serde(flatten)]
    ui: Ui,
}

struct Control {
    reference: String,
    element: Element,
    center: Option<Position>,
}

struct Controls {
    window: i64,
    snapshot: u32,
    controls: Vec<Control>,
}

struct Shot {
    data: String,
    frame: Frame,
}

struct State {
    window: Window,
    snapshot: u32,
    controls: Vec<Control>,
    shot: Option<Shot>,
}

enum Subject {
    Primary,
    Desktop,
    Active,
    Window(i64),
    Crop(Rect),
}

struct Capture {
    subject: Subject,
    max_width: Option<i64>,
}

struct Batch {
    actions: Vec<Action>,
    frame: Option<u64>,
    verify: Option<Verify>,
    capture: Option<Capture>,
}

struct Verified {
    elapsed: Duration,
    detail: String,
}

struct Outcome {
    completed: usize,
    routes: Vec<Route>,
    clipboard: Vec<String>,
    cursor: Option<Position>,
    frame: Option<Frame>,
    verified: Option<Verified>,
    shot: Option<Shot>,
}

enum Plan {
    Helper(Vec<Step>),
    Wait(Duration),
    Read,
    Write(String),
}

#[derive(Default)]
struct View {
    issued: u64,
    frames: VecDeque<Frame>,
    refs: VecDeque<(String, u64, Target)>,
}

#[derive(Default)]
pub(crate) struct Desktop {
    helper: Helper,
    view: Mutex<View>,
}

fn round(value: f64) -> i64 {
    (value + 0.5).floor() as i64
}

fn partial(error: anyhow::Error, completed: usize) -> anyhow::Error {
    let refusal = error.downcast_ref::<Refusal>();
    let done = completed + refusal.map_or(0, |refusal| refusal.completed_count);
    let failed = refusal
        .and_then(|refusal| refusal.failed_index)
        .map_or(done, |index| completed + index);
    anyhow!("PARTIAL_BATCH: completed_count={done} failed_index={failed}. {error}")
}

impl Frame {
    fn scale(&self) -> f64 {
        self.width as f64 / self.region.width as f64
    }

    fn to_screen(&self, x: i64, y: i64) -> Position {
        Position {
            x: round(self.region.x as f64 + x as f64 / self.scale()),
            y: round(self.region.y as f64 + y as f64 / self.scale()),
        }
    }

    fn to_image(&self, point: Position) -> Position {
        Position {
            x: round((point.x - self.region.x) as f64 * self.scale()),
            y: round((point.y - self.region.y) as f64 * self.scale()),
        }
    }

    fn center(&self, bounds: Rect) -> Option<Position> {
        let scale = self.scale();
        self.region.contains(bounds).then(|| {
            let corner = self.to_image(Position {
                x: bounds.x,
                y: bounds.y,
            });
            let half = |length: i64| round(length as f64 * scale) as f64 / 2.0;
            Position {
                x: round(corner.x as f64 + half(bounds.width)),
                y: round(corner.y as f64 + half(bounds.height)),
            }
        })
    }

    fn point(&self, label: &str, x: i64, y: i64) -> Result<Position> {
        ensure!(
            (0..self.width).contains(&x) && (0..self.height).contains(&y),
            "OUT_OF_FRAME: {label} ({x},{y}) is outside frame {} ({}x{}). Take a screenshot that includes the target and use coordinates inside that image.",
            self.id,
            self.width,
            self.height
        );
        Ok(self.to_screen(x, y))
    }

    fn cut(&self, crop: Rect) -> Result<Rect> {
        ensure!(
            crop.x + crop.width <= self.width && crop.y + crop.height <= self.height,
            "crop must fit inside frame {} ({}x{})",
            self.id,
            self.width,
            self.height
        );
        let start = self.to_screen(crop.x, crop.y);
        let end = self.to_screen(crop.x + crop.width, crop.y + crop.height);
        Ok(Rect {
            x: start.x,
            y: start.y,
            width: (end.x - start.x).max(1),
            height: (end.y - start.y).max(1),
        })
    }
}

impl View {
    fn frame(&self, id: u64) -> Option<&Frame> {
        self.frames.iter().find(|frame| frame.id == id)
    }

    fn pointed(&self, id: Option<u64>) -> Result<&Frame> {
        ensure!(
            !self.frames.is_empty(),
            "Take a screenshot first — pointing needs a picture to point at."
        );
        let id = id.context("FRAME_REQUIRED: coordinate actions must include the frameId returned with the screenshot they came from.")?;
        self.frame(id).with_context(|| format!("STALE_FRAME: frame {id} is no longer retained. Take a screenshot or call get_window_state again and point at the new frame."))
    }

    fn target(&self, reference: &str, live: Option<u64>) -> Result<Target> {
        let (_, generation, target) = self
            .refs
            .iter()
            .find(|(known, ..)| known == reference)
            .with_context(|| format!("UNKNOWN_UI_REF: {reference}. Call get_window_state or find_ui again and use a ref from that reply."))?;
        ensure!(
            live == Some(*generation),
            "STALE_REF: {reference} was issued by a desktop helper that is no longer active, so it no longer identifies anything. Call get_window_state again and use a ref from that reply."
        );
        Ok(target.clone())
    }

    fn plan(&self, action: Action, frame: Option<u64>, live: Option<u64>) -> Result<Plan> {
        let label = action.name();
        let step = match action {
            Action::ClickRef { reference } => Step::ClickUi {
                target: self.target(&reference.0, live)?,
            },
            Action::SetValue { reference, text } => Step::SetValueUi {
                target: self.target(&reference.0, live)?,
                value: text.0,
            },
            Action::Click { x, y, button } => {
                let Position { x, y } = self.pointed(frame)?.point(label, x.0, y.0)?;
                Step::Click { x, y, button }
            }
            Action::DoubleClick { x, y, button } => {
                let Position { x, y } = self.pointed(frame)?.point(label, x.0, y.0)?;
                Step::DoubleClick { x, y, button }
            }
            Action::Move { x, y } => {
                let Position { x, y } = self.pointed(frame)?.point(label, x.0, y.0)?;
                Step::Move { x, y }
            }
            Action::Scroll {
                x,
                y,
                scroll_x,
                scroll_y,
            } => {
                let Position { x, y } = self.pointed(frame)?.point(label, x.0, y.0)?;
                Step::Scroll {
                    x,
                    y,
                    scroll_x: scroll_x.map_or(0, |amount| amount.0),
                    scroll_y: scroll_y.map_or(0, |amount| amount.0),
                }
            }
            Action::Drag { path, button } => {
                let frame = self.pointed(frame)?;
                let points = path
                    .0
                    .iter()
                    .enumerate()
                    .map(|(index, Point { x, y })| {
                        frame.point(&format!("drag point {}", index + 1), x.0, y.0)
                    })
                    .collect::<Result<Vec<_>>>()?;
                Step::Drag {
                    xs: points.iter().map(|point| point.x).collect(),
                    ys: points.iter().map(|point| point.y).collect(),
                    button,
                }
            }
            Action::Type { text } => Step::Type { text: text.0 },
            Action::Keypress { keys } => Step::Keypress {
                keys: keys.0.into_iter().map(|key| key.0).collect(),
            },
            Action::Focus { window } => Step::Focus { window: window.0 },
            Action::Wait { ms } => {
                return Ok(Plan::Wait(tools::millis(ms, 2000)));
            }
            Action::ReadClipboard {} => return Ok(Plan::Read),
            Action::WriteClipboard { text } => return Ok(Plan::Write(text.0)),
        };
        Ok(Plan::Helper(vec![step]))
    }

    async fn shot(
        &mut self,
        image: Image,
        file: &std::path::Path,
        window: Option<i64>,
        geometry: Option<Rect>,
    ) -> Result<Shot> {
        let Image {
            region,
            image,
            capture_mode,
        } = image;
        ensure!(
            region.width > 0 && region.height > 0 && image.width > 0 && image.height > 0,
            "The desktop helper returned invalid screenshot geometry."
        );
        let png = tokio::fs::read(file)
            .await
            .context("The screen capture produced no image.")?;
        ensure!(!png.is_empty(), "The screen capture came back empty.");
        self.issued += 1;
        let frame = Frame {
            id: self.issued,
            window,
            region,
            window_geometry: geometry,
            capture_mode,
            width: image.width,
            height: image.height,
        };
        self.frames.push_back(frame.clone());
        if self.frames.len() > MAX_FRAMES {
            self.frames.pop_front();
        }
        Ok(Shot {
            data: STANDARD.encode(png),
            frame,
        })
    }

    fn controls(
        &mut self,
        window: i64,
        ui: Ui,
        frame: Option<&Frame>,
        generation: Option<u64>,
    ) -> Vec<Control> {
        let snapshot = ui.snapshot;
        ui.elements
            .into_iter()
            .enumerate()
            .map(|(index, element)| {
                let number = index + 1;
                let reference = match generation {
                    Some(generation) if !element.runtime_key.is_empty() => {
                        let reference = format!("g{generation}_s{snapshot}_e{number}");
                        let target = Target {
                            window,
                            snapshot_id: snapshot,
                            runtime_key: element.runtime_key.clone(),
                        };
                        self.refs.push_back((reference.clone(), generation, target));
                        if self.refs.len() > MAX_REFS {
                            self.refs.pop_front();
                        }
                        reference
                    }
                    _ => format!("unavailable-{snapshot}-{number}"),
                };
                Control {
                    reference,
                    center: frame.and_then(|frame| frame.center(element.bounds)),
                    element,
                }
            })
            .collect()
    }
}

impl Desktop {
    pub(crate) async fn warm(&self) -> Result<()> {
        self.helper.request::<IgnoredAny>(&Request::Warm).await?;
        Ok(())
    }

    pub(crate) async fn shutdown(&self) {
        self.helper.shutdown().await;
    }

    async fn windows(&self) -> Result<Windows> {
        self.helper.request(&Request::Windows).await
    }

    async fn active(&self) -> Result<Active> {
        self.helper.request(&Request::Active).await
    }

    async fn wait_for(&self, title: &str, limit: Duration) -> Result<Window> {
        let title = title.trim().to_lowercase();
        ensure!(!title.is_empty(), "wait_for needs a window title");
        let started = Instant::now();
        loop {
            let found = self
                .windows()
                .await?
                .windows
                .into_iter()
                .find(|window| window.title.to_lowercase().contains(&title));
            if let Some(window) = found {
                return Ok(window);
            }
            ensure!(
                started.elapsed() < limit,
                "WAIT_TIMEOUT: no matching window appeared within {} ms",
                limit.as_millis()
            );
            sleep(Duration::from_millis(100)).await;
        }
    }

    async fn find(&self, window: Option<i64>, query: &str, limit: i64) -> Result<Controls> {
        let mut view = self.view.lock().await;
        let frame = view.frames.back().cloned();
        self.search(&mut view, window, query, "", limit, frame.as_ref())
            .await
    }

    async fn search(
        &self,
        view: &mut View,
        id: Option<i64>,
        query: &str,
        role: &str,
        max_results: i64,
        frame: Option<&Frame>,
    ) -> Result<Controls> {
        let Found { window, ui } = self
            .helper
            .request(&Request::FindUi {
                id,
                query,
                role,
                max_results,
            })
            .await?;
        let generation = self.helper.generation().await;
        Ok(Controls {
            window,
            snapshot: ui.snapshot,
            controls: view.controls(window, ui, frame, generation),
        })
    }

    async fn state(
        &self,
        id: Option<i64>,
        screenshot: bool,
        max_width: Option<i64>,
        max_results: i64,
    ) -> Result<State> {
        let mut view = self.view.lock().await;
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("screen.png");
        let Snapshot { window, ui, image } = self
            .helper
            .request(&Request::Snapshot {
                id,
                include_screenshot: screenshot,
                include_ui: true,
                max_width: max_width.unwrap_or(DEFAULT_WIDTH),
                max_results,
                file: screenshot.then_some(&file),
            })
            .await?;
        let generation = self.helper.generation().await;
        let shot = if screenshot {
            let image =
                image.context("The desktop helper returned invalid screenshot geometry.")?;
            let region = image.region;
            Some(
                view.shot(image, &file, Some(window.id), Some(region))
                    .await?,
            )
        } else {
            None
        };
        let snapshot = ui.snapshot;
        let frame = shot.as_ref().map(|shot| &shot.frame);
        let controls = view.controls(window.id, ui, frame, generation);
        Ok(State {
            window,
            snapshot,
            controls,
            shot,
        })
    }

    async fn primary(&self, max_width: Option<i64>) -> Result<Shot> {
        let mut view = self.view.lock().await;
        let capture = Capture {
            subject: Subject::Primary,
            max_width,
        };
        self.capture(&mut view, capture, None).await
    }

    async fn capture(
        &self,
        view: &mut View,
        capture: Capture,
        source: Option<&Frame>,
    ) -> Result<Shot> {
        let mut region = None;
        let mut default = DEFAULT_WIDTH;
        let id = match capture.subject {
            Subject::Primary | Subject::Desktop => None,
            Subject::Active => self.active().await?.window.map(|window| window.id),
            Subject::Window(id) => Some(id),
            Subject::Crop(crop) => {
                region = Some(source.context(CROP_FRAME)?.cut(crop)?);
                default = crop.width.min(MAX_WIDTH);
                None
            }
        };
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("screen.png");
        let image: Image = self
            .helper
            .request(&Request::Capture {
                id,
                region,
                full: matches!(capture.subject, Subject::Desktop),
                max_width: capture.max_width.unwrap_or(default),
                file: &file,
            })
            .await?;
        let (window, geometry) = match source.filter(|_| region.is_some()) {
            Some(frame) => (frame.window, frame.window_geometry),
            None => (id, id.map(|_| image.region)),
        };
        view.shot(image, &file, window, geometry).await
    }

    async fn perform(&self, batch: Batch) -> Result<Outcome> {
        let mut view = self.view.lock().await;
        let requested = batch.frame.and_then(|id| view.frame(id)).cloned();
        if let Some(Subject::Crop(_)) = batch.capture.as_ref().map(|capture| &capture.subject) {
            let id = batch.frame.context(CROP_FRAME)?;
            ensure!(
                requested.is_some(),
                "STALE_FRAME: captureCrop is for frame {id}, but that frame is no longer retained. Take a new screenshot and crop that frame."
            );
        }
        let live = self.helper.generation().await;
        let mut plans: Vec<Plan> = Vec::new();
        for action in batch.actions {
            match (plans.last_mut(), view.plan(action, batch.frame, live)?) {
                (Some(Plan::Helper(steps)), Plan::Helper(step)) => steps.extend(step),
                (_, plan) => plans.push(plan),
            }
        }
        let mut outcome = self.run(&plans, requested.as_ref()).await?;
        outcome.frame = requested.clone().or_else(|| view.frames.back().cloned());
        if let Some(verify) = &batch.verify {
            let verified = self.verify(&mut view, verify).await.map_err(|error| {
                anyhow!(
                    "POSTCONDITION_FAILED: completed_count={}. {error}",
                    outcome.completed
                )
            })?;
            outcome.verified = Some(verified);
        }
        if let Some(capture) = batch.capture {
            outcome.shot = Some(self.capture(&mut view, capture, requested.as_ref()).await?);
        }
        Ok(outcome)
    }

    async fn run(&self, plans: &[Plan], frame: Option<&Frame>) -> Result<Outcome> {
        let mut completed = 0;
        let mut routes = Vec::new();
        let mut clipboard = Vec::new();
        let mut cursor = None;
        for plan in plans {
            let mut count = 1;
            match plan {
                Plan::Helper(steps) => {
                    let acted: Acted = self
                        .helper
                        .request(&Request::Act {
                            actions: steps,
                            frame,
                        })
                        .await
                        .map_err(|error| partial(error, completed))?;
                    cursor = Some(acted.cursor);
                    routes.extend(acted.routes);
                    count = steps.len();
                }
                Plan::Wait(pause) => {
                    sleep(*pause).await;
                    routes.push(Route::Local);
                }
                Plan::Read => {
                    let reply: Clipboard = self
                        .helper
                        .request(&Request::ReadClipboard)
                        .await
                        .map_err(|error| partial(error, completed))?;
                    clipboard.push(reply.text);
                    routes.push(Route::Local);
                }
                Plan::Write(text) => {
                    self.helper
                        .request::<IgnoredAny>(&Request::WriteClipboard { text })
                        .await
                        .map_err(|error| partial(error, completed))?;
                    routes.push(Route::Local);
                }
            }
            completed += count;
        }
        if cursor.is_some() && !matches!(plans.last(), Some(Plan::Helper(_))) {
            let pointer: Pointer = self.helper.request(&Request::Cursor).await?;
            cursor = Some(pointer.cursor);
        }
        Ok(Outcome {
            completed,
            routes,
            clipboard,
            cursor,
            frame: None,
            verified: None,
            shot: None,
        })
    }

    async fn verify(&self, view: &mut View, verify: &Verify) -> Result<Verified> {
        let limit = tools::millis(verify.timeout_ms, 2000);
        let window = verify.window.map(|id| id.0);
        let wanted = verify.pattern.as_ref().map_or("", |text| text.0.as_str());
        let role = verify.role.as_ref().map_or("", |text| text.0.as_str());
        let needle = wanted.trim().to_lowercase();
        let started = Instant::now();
        loop {
            let detail = match verify.until {
                Until::Foreground => self
                    .active()
                    .await?
                    .window
                    .filter(|active| Some(active.id) == window)
                    .map(|active| format!("window {} is foreground", active.id)),
                Until::WindowExists | Until::WindowClosed => {
                    let found = self
                        .windows()
                        .await?
                        .windows
                        .into_iter()
                        .find(|window| window.named(&needle));
                    match (verify.until, found) {
                        (Until::WindowExists, Some(found)) => {
                            Some(format!("found window {} {}", found.id, json!(found.title)))
                        }
                        (Until::WindowClosed, None) => {
                            Some(format!("no window matches {}", json!(wanted)))
                        }
                        _ => None,
                    }
                }
                Until::UiAppears | Until::UiDisappears => {
                    let found = self.search(view, window, wanted, role, 1, None).await;
                    match (verify.until, found) {
                        (Until::UiDisappears, Err(error)) if window_gone(&error) => {
                            Some("target window/control is gone".to_owned())
                        }
                        (_, Err(error)) => bail!(error),
                        (Until::UiAppears, Ok(found)) => found
                            .controls
                            .first()
                            .map(|control| format!("found {}", control.reference)),
                        (_, Ok(found)) => found
                            .controls
                            .is_empty()
                            .then(|| format!("no control matches {}", json!(wanted))),
                    }
                }
            };
            if let Some(detail) = detail {
                return Ok(Verified {
                    elapsed: started.elapsed(),
                    detail,
                });
            }
            ensure!(
                started.elapsed() < limit,
                "VERIFY_TIMEOUT: {} was not satisfied within {} ms",
                verify.until.name(),
                limit.as_millis()
            );
            sleep(Duration::from_millis(50)).await;
        }
    }
}

fn window_gone(error: &anyhow::Error) -> bool {
    let message = error.to_string();
    message.contains("WINDOW_NOT_FOUND") || message.contains("UIA_FAILED: no accessible window")
}
