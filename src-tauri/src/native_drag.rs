//! File drags through AppKit. WebKit hands the page dropped files without their paths and cannot drag files out of
//! a window, so the page asks the shell for both.

use objc2::rc::Retained;
use objc2::runtime::{NSObjectProtocol, ProtocolObject};
use objc2::{AllocAnyThread, ClassType, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSApp, NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource, NSEvent, NSEventModifierFlags,
    NSEventType, NSImage, NSPasteboard, NSPasteboardNameDrag, NSWindow,
};
use objc2_foundation::{NSArray, NSData, NSObject, NSPoint, NSRect, NSSize, NSString, NSURL};
use tauri::{AppHandle, Manager, WebviewWindow};

define_class!(
    /// Offers dragged files for copying only, so another app never moves them out of the project.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "TinyVscFileDragSource"]
    struct FileDragSource;

    // SAFETY: NSObject already conforms to NSObjectProtocol, and the class adds nothing that breaks it.
    unsafe impl NSObjectProtocol for FileDragSource {}

    // SAFETY: The method matches the selector's signature in NSDraggingSource, and the protocol's other methods
    // are optional.
    unsafe impl NSDraggingSource for FileDragSource {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operation_mask(&self, _session: &NSDraggingSession, _context: NSDraggingContext) -> NSDragOperation {
            NSDragOperation::Copy
        }
    }
);

impl FileDragSource {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        // SAFETY: `init` is NSObject's initializer, and the class has no fields of its own to set up.
        unsafe { msg_send![Self::alloc(mtm), init] }
    }
}

/// Runs `f` on the main thread, where AppKit wants to be called, and waits for its result.
fn on_main_thread<R: Send + 'static>(app: &AppHandle, f: impl FnOnce(MainThreadMarker) -> R + Send + 'static) -> Result<R, String> {
    if let Some(mtm) = MainThreadMarker::new() {
        return Ok(f(mtm));
    }
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        if let Some(mtm) = MainThreadMarker::new() {
            // The caller waits for this result, so the channel is open unless the app is quitting.
            let _ = tx.send(f(mtm));
        }
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())
}

/// Paths of the files on the drag pasteboard. It holds the drag that just dropped until the next drag starts.
pub fn dropped_paths(app: &AppHandle) -> Vec<String> {
    on_main_thread(app, |_| {
        // SAFETY: AppKit defines the pasteboard name constant before any app code runs.
        let pasteboard = NSPasteboard::pasteboardWithName(unsafe { NSPasteboardNameDrag });
        let classes = NSArray::from_slice(&[NSURL::class()]);
        // SAFETY: Every class in the array conforms to NSPasteboardReading, and AppKit takes no options as none.
        let Some(items) = (unsafe { pasteboard.readObjectsForClasses_options(&classes, None) }) else {
            return Vec::new();
        };
        items
            .iter()
            .filter_map(|item| {
                let url = item.downcast::<NSURL>().ok()?;
                // A file reference URL like `file:///.file/id=...` needs resolving to its path.
                url.isFileURL().then(|| url.filePathURL()?.path()).flatten().map(|path| path.to_string())
            })
            .collect()
    })
    .unwrap_or_default()
}

/// Drags files out of the window from the cursor, showing `image`, a PNG drawn at `scale` pixels per point.
pub fn start_drag(window: &WebviewWindow, paths: Vec<String>, image: Vec<u8>, scale: f64) -> Result<(), String> {
    if paths.is_empty() || image.is_empty() || scale <= 0.0 {
        return Err("a file drag needs paths and an image".to_owned());
    }
    let target = window.clone();
    on_main_thread(window.app_handle(), move |mtm| {
        let ns_window = target.ns_window().map_err(|e| e.to_string())?;
        // SAFETY: Tauri hands out a pointer to the window's NSWindow, which lives while `target` does, and this runs
        // on the main thread that owns it.
        let ns_window = unsafe { &*ns_window.cast::<NSWindow>() };
        begin(mtm, ns_window, &paths, &image, scale)
    })?
}

fn begin(mtm: MainThreadMarker, window: &NSWindow, paths: &[String], image: &[u8], scale: f64) -> Result<(), String> {
    let view = window.contentView().ok_or("the window has no content view")?;
    let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(image)).ok_or("the drag image is not an image")?;
    let pixels = image.size();
    let size = NSSize::new(pixels.width / scale, pixels.height / scale);
    image.setSize(size);
    let cursor = window.mouseLocationOutsideOfEventStream();
    // Below and right of the cursor, like a dragged tab, in the view's bottom-up coordinates.
    let frame = NSRect::new(NSPoint::new(cursor.x, cursor.y - size.height), size);
    let items: Vec<_> = paths
        .iter()
        .map(|path| {
            let url = NSURL::fileURLWithPath(&NSString::from_str(path));
            let item = NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), &ProtocolObject::from_retained(url));
            // SAFETY: The contents of a dragging frame may be any image, and AppKit retains the one it gets.
            unsafe { item.setDraggingFrame_contents(frame, Some(&image)) };
            item
        })
        .collect();
    let items = NSArray::from_retained_slice(&items);
    let timestamp = NSApp(mtm).currentEvent().map_or(0.0, |event| event.timestamp());
    let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseDragged,
        cursor,
        NSEventModifierFlags::empty(),
        timestamp,
        window.windowNumber(),
        None,
        0,
        1,
        1.0,
    )
    .ok_or("cannot start the drag")?;
    // The dragging session keeps the source until the drag ends.
    view.beginDraggingSessionWithItems_event_source(&items, &event, ProtocolObject::from_ref(&*FileDragSource::new(mtm)));
    Ok(())
}
