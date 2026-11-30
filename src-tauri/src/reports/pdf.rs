//! Prints report HTML to a PDF file through the system webview. On Windows
//! that is WebView2 (Chromium, like Electron's printToPDF), driven by a hidden
//! window: load the HTML, wait for the navigation, print.

use crate::error::{AppError, AppResult, ErrorCode};
use std::path::Path;

/// The page footer: generated-at text on the left, "Page X of Y" on the right.
/// The report CSS already asks for it through `@page` margin boxes, which
/// WebView2 honours; WebKit ignores them, so macOS stamps it onto the PDF.
pub struct Footer {
    pub left: String,
    pub page_numbers: bool,
}

#[cfg(windows)]
pub async fn print(app: &tauri::AppHandle, html: &str, path: &Path, landscape: bool, _footer: &Footer) -> AppResult<()> {
    use std::sync::{Arc, Mutex};
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    use tokio::sync::oneshot;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE,
        COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
    };
    use webview2_com::{NavigationCompletedEventHandler, PrintToPdfCompletedHandler};
    use windows::core::{Interface, HSTRING};

    let failed = |message: &str, details: String| AppError::with_details(ErrorCode::Unknown, message, details);
    let label = format!("report-{}", uuid::Uuid::new_v4().simple());
    let blank: tauri::Url = "about:blank".parse().expect("valid url");
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(blank))
        .visible(false)
        .build()
        .map_err(|e| failed("Could not prepare the report.", e.to_string()))?;

    let result = async {
        // 1. Load the HTML and wait until it has rendered.
        let (loaded_tx, loaded_rx) = oneshot::channel::<bool>();
        let loaded_tx = Arc::new(Mutex::new(Some(loaded_tx)));
        let page = html.to_string();
        window
            .with_webview(move |webview| {
                let run = || -> windows::core::Result<()> {
                    let core = unsafe { webview.controller().CoreWebView2()? };
                    let handler = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                        let ok = match args {
                            Some(args) => {
                                let mut success = windows::core::BOOL::default();
                                unsafe { args.IsSuccess(&mut success)? };
                                success.as_bool()
                            }
                            None => false,
                        };
                        if let Some(tx) = loaded_tx.lock().unwrap().take() {
                            let _ = tx.send(ok);
                        }
                        Ok(())
                    }));
                    let mut token = Default::default();
                    unsafe {
                        core.add_NavigationCompleted(&handler, &mut token)?;
                        core.NavigateToString(&HSTRING::from(page))?;
                    }
                    Ok(())
                };
                if let Err(e) = run() {
                    crate::logger::error("reports", "could not load the report page", Some(serde_json::json!(e.to_string())));
                }
            })
            .map_err(|e| failed("Could not prepare the report.", e.to_string()))?;
        if !loaded_rx.await.unwrap_or(false) {
            return Err(failed("Could not render the report.", "navigation failed".into()));
        }

        // 2. Print. A4, margins matching the page CSS so its footer boxes fit.
        let (printed_tx, printed_rx) = oneshot::channel::<Result<bool, String>>();
        let printed_tx = Arc::new(Mutex::new(Some(printed_tx)));
        let target = path.display().to_string();
        window
            .with_webview(move |webview| {
                let send = {
                    let printed_tx = printed_tx.clone();
                    move |result: Result<bool, String>| {
                        if let Some(tx) = printed_tx.lock().unwrap().take() {
                            let _ = tx.send(result);
                        }
                    }
                };
                let run = || -> windows::core::Result<()> {
                    let core: ICoreWebView2_7 = unsafe { webview.controller().CoreWebView2()? }.cast()?;
                    let environment: ICoreWebView2Environment6 = webview.environment().cast()?;
                    let settings = unsafe { environment.CreatePrintSettings()? };
                    unsafe {
                        settings.SetOrientation(if landscape {
                            COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE
                        } else {
                            COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT
                        })?;
                        settings.SetPageWidth(8.27)?;
                        settings.SetPageHeight(11.69)?;
                        settings.SetMarginTop(14.0 / 25.4)?;
                        settings.SetMarginLeft(14.0 / 25.4)?;
                        settings.SetMarginRight(14.0 / 25.4)?;
                        settings.SetMarginBottom(18.0 / 25.4)?;
                        settings.SetShouldPrintBackgrounds(true)?;
                        settings.SetShouldPrintHeaderAndFooter(false)?;
                    }
                    let done = send.clone();
                    let handler = PrintToPdfCompletedHandler::create(Box::new(move |status, ok| {
                        done(status.map(|_| ok).map_err(|e| e.to_string()));
                        Ok(())
                    }));
                    unsafe { core.PrintToPdf(&HSTRING::from(target), &settings, &handler)? };
                    Ok(())
                };
                if let Err(e) = run() {
                    send(Err(e.to_string()));
                }
            })
            .map_err(|e| failed("Could not print the report.", e.to_string()))?;
        match printed_rx.await {
            Ok(Ok(true)) => Ok(()),
            Ok(Ok(false)) => Err(failed("Could not write the PDF file.", "PrintToPdf reported failure".into())),
            Ok(Err(e)) => Err(failed("Could not write the PDF file.", e)),
            Err(_) => Err(failed("Could not write the PDF file.", "print was cancelled".into())),
        }
    }
    .await;

    let _ = window.destroy();
    result
}

/// macOS: the same idea on WKWebView. A hidden window loads the HTML (under a
/// marker base URL so its page-load event can be told apart from the initial
/// about:blank), then an `NSPrintOperation` saves the paginated pages straight
/// to the file - no print panel, no progress panel.
#[cfg(target_os = "macos")]
pub async fn print(app: &tauri::AppHandle, html: &str, path: &Path, landscape: bool, footer: &Footer) -> AppResult<()> {
    use std::sync::{Arc, Mutex};
    use tauri::webview::PageLoadEvent;
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    use tokio::sync::oneshot;

    const BASE_URL: &str = "https://report.jira-auto-logger.invalid/";

    let failed = |message: &str, details: String| AppError::with_details(ErrorCode::Unknown, message, details);
    let label = format!("report-{}", uuid::Uuid::new_v4().simple());
    let blank: tauri::Url = "about:blank".parse().expect("valid url");

    let (loaded_tx, loaded_rx) = oneshot::channel::<()>();
    let loaded_tx = Arc::new(Mutex::new(Some(loaded_tx)));
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(blank))
        .visible(false)
        .inner_size(800.0, 1100.0)
        .on_page_load(move |_, payload| {
            if payload.event() == PageLoadEvent::Finished && payload.url().as_str().starts_with(BASE_URL) {
                if let Some(tx) = loaded_tx.lock().unwrap().take() {
                    let _ = tx.send(());
                }
            }
        })
        .build()
        .map_err(|e| failed("Could not prepare the report.", e.to_string()))?;

    let result = async {
        // 1. Load the HTML and wait until it has rendered.
        let page = html.to_string();
        window
            .with_webview(move |webview| {
                let webview = unsafe { &*(webview.inner() as *const objc2_web_kit::WKWebView) };
                let base = objc2_foundation::NSURL::URLWithString(&objc2_foundation::NSString::from_str(BASE_URL));
                unsafe { webview.loadHTMLString_baseURL(&objc2_foundation::NSString::from_str(&page), base.as_deref()) };
            })
            .map_err(|e| failed("Could not prepare the report.", e.to_string()))?;
        tokio::time::timeout(std::time::Duration::from_secs(30), loaded_rx)
            .await
            .map_err(|_| failed("Could not render the report.", "page load timed out".into()))?
            .map_err(|_| failed("Could not render the report.", "page load was cancelled".into()))?;

        // 2. Print to the file. A4, margins matching the page CSS.
        let (printed_tx, printed_rx) = oneshot::channel::<bool>();
        let target = path.to_path_buf();
        window
            .with_webview(move |webview| mac::print_to_file(webview, &target, landscape, printed_tx))
            .map_err(|e| failed("Could not print the report.", e.to_string()))?;
        match tokio::time::timeout(std::time::Duration::from_secs(60), printed_rx).await {
            Ok(Ok(true)) if path.exists() => mac::stamp_footer(path, footer)
                .map_err(|e| failed("Could not add the page footer.", e.into())),
            Ok(Ok(_)) => Err(failed("Could not write the PDF file.", "print operation reported failure".into())),
            Ok(Err(_)) => Err(failed("Could not write the PDF file.", "print was cancelled".into())),
            Err(_) => Err(failed("Could not write the PDF file.", "print timed out".into())),
        }
    }
    .await;

    let _ = window.destroy();
    result
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, NSObject, ProtocolObject};
    use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSPaperOrientation, NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob, NSPrintingPaginationMode,
        NSWindow,
    };
    use objc2_foundation::{NSCopying, NSSize, NSURL};
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::path::Path;
    use tokio::sync::oneshot;

    pub struct Ivars {
        done: RefCell<Option<oneshot::Sender<bool>>>,
    }

    define_class!(
        // Receives `printOperationDidRun:success:contextInfo:` once the
        // operation has written the file.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "JALReportPrintDelegate"]
        #[ivars = Ivars]
        struct PrintDelegate;

        impl PrintDelegate {
            #[unsafe(method(printOperationDidRun:success:contextInfo:))]
            fn did_run(&self, _operation: &NSPrintOperation, success: Bool, _context: *mut c_void) {
                if let Some(tx) = self.ivars().done.borrow_mut().take() {
                    let _ = tx.send(success.as_bool());
                }
            }
        }
    );

    const MM: f64 = 72.0 / 25.4;

    pub fn print_to_file(webview: tauri::webview::PlatformWebview, path: &Path, landscape: bool, done: oneshot::Sender<bool>) {
        let Some(mtm) = MainThreadMarker::new() else {
            let _ = done.send(false);
            return;
        };
        let Some(url) = NSURL::from_file_path(path) else {
            let _ = done.send(false);
            return;
        };
        let web = unsafe { &*(webview.inner() as *const objc2_web_kit::WKWebView) };
        let window = unsafe { &*(webview.ns_window() as *const NSWindow) };

        let info: Retained<NSPrintInfo> = NSPrintInfo::sharedPrintInfo().copy();
        let (width, height) = (210.0 * MM, 297.0 * MM);
        info.setPaperSize(NSSize::new(width, height));
        info.setOrientation(if landscape { NSPaperOrientation::Landscape } else { NSPaperOrientation::Portrait });
        info.setTopMargin(14.0 * MM);
        info.setLeftMargin(14.0 * MM);
        info.setRightMargin(14.0 * MM);
        info.setBottomMargin(18.0 * MM);
        info.setHorizontalPagination(NSPrintingPaginationMode::Fit);
        info.setVerticalPagination(NSPrintingPaginationMode::Automatic);
        info.setHorizontallyCentered(false);
        info.setVerticallyCentered(false);
        unsafe {
            info.setJobDisposition(NSPrintSaveJob);
            let url_object: &AnyObject = &url;
            info.dictionary().setObject_forKey(url_object, ProtocolObject::from_ref(NSPrintJobSavingURL));
        }

        let operation = unsafe { web.printOperationWithPrintInfo(&info) };
        operation.setShowsPrintPanel(false);
        operation.setShowsProgressPanel(false);
        // WKWebView's print view starts with a zero frame, which prints blank pages.
        if let Some(view) = operation.view() {
            view.setFrame(objc2_foundation::NSRect::new(
                objc2_foundation::NSPoint::new(0.0, 0.0),
                NSSize::new(width, height),
            ));
        }

        let delegate = PrintDelegate::alloc(mtm).set_ivars(Ivars { done: RefCell::new(Some(done)) });
        let delegate: Retained<PrintDelegate> = unsafe { msg_send![super(delegate), init] };
        unsafe {
            operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                window,
                Some(&delegate),
                Some(sel!(printOperationDidRun:success:contextInfo:)),
                std::ptr::null_mut(),
            );
        }
        // The operation does not retain its delegate and the callback can come
        // after this returns; one tiny object per report is fine to keep.
        std::mem::forget(delegate);
    }

    /// Writes the footer onto every page of the printed PDF: FreeText
    /// annotations burned into the page content, so it is plain text like the
    /// rest of the report. Same spot, size and colour as the CSS margin boxes.
    pub fn stamp_footer(path: &Path, footer: &super::Footer) -> Result<(), &'static str> {
        use objc2::AnyThread;
        use objc2_app_kit::{NSColor, NSFont, NSTextAlignment};
        use objc2_foundation::{NSDictionary, NSNumber, NSPoint, NSRect, NSString};
        use objc2_pdf_kit::{
            PDFAnnotation, PDFAnnotationSubtypeFreeText, PDFBorder, PDFDisplayBox, PDFDocument,
            PDFDocumentBurnInAnnotationsOption,
        };

        if footer.left.is_empty() && !footer.page_numbers {
            return Ok(());
        }
        let url = NSURL::from_file_path(path).ok_or("invalid path")?;
        let document = unsafe { PDFDocument::initWithURL(PDFDocument::alloc(), &url) }.ok_or("could not open the PDF")?;
        let font = NSFont::fontWithName_size(&NSString::from_str("Arial"), 6.0).unwrap_or_else(|| NSFont::systemFontOfSize(6.0));
        let ink = NSColor::colorWithSRGBRed_green_blue_alpha(0.2, 0.2, 0.2, 1.0);
        let no_fill = NSColor::clearColor();
        let border = unsafe { PDFBorder::new() };
        unsafe { border.setLineWidth(0.0) };

        let count = unsafe { document.pageCount() };
        for index in 0..count {
            let Some(page) = (unsafe { document.pageAtIndex(index) }) else { continue };
            let bounds = unsafe { page.boundsForBox(PDFDisplayBox::MediaBox) };
            let half = (bounds.size.width - 28.0 * MM) / 2.0;
            let y = bounds.origin.y + 9.0 * MM - 8.0;
            let add = |text: &str, x: f64, alignment: NSTextAlignment| {
                let rect = NSRect::new(NSPoint::new(x, y), NSSize::new(half, 16.0));
                let note = unsafe {
                    PDFAnnotation::initWithBounds_forType_withProperties(
                        PDFAnnotation::alloc(),
                        rect,
                        PDFAnnotationSubtypeFreeText,
                        None,
                    )
                };
                unsafe {
                    note.setContents(Some(&NSString::from_str(text)));
                    note.setFont(Some(&font));
                    note.setFontColor(Some(&ink));
                    note.setColor(&no_fill);
                    note.setBorder(Some(&border));
                    note.setAlignment(alignment);
                    page.addAnnotation(&note);
                }
            };
            if !footer.left.is_empty() {
                add(&footer.left, bounds.origin.x + 14.0 * MM, NSTextAlignment::Left);
            }
            if footer.page_numbers {
                let text = format!("Page {} of {}", index + 1, count);
                add(&text, bounds.origin.x + 14.0 * MM + half, NSTextAlignment::Right);
            }
        }

        let burn_in = NSNumber::new_bool(true);
        let options = NSDictionary::from_slices(&[unsafe { PDFDocumentBurnInAnnotationsOption }], &[&*burn_in as &AnyObject]);
        if unsafe { document.writeToURL_withOptions(&url, Some(&options)) } {
            Ok(())
        } else {
            Err("could not save the PDF")
        }
    }
}

/// Linux (WebKitGTK) printing is not implemented yet.
#[cfg(not(any(windows, target_os = "macos")))]
pub async fn print(_app: &tauri::AppHandle, _html: &str, _path: &Path, _landscape: bool, _footer: &Footer) -> AppResult<()> {
    Err(AppError::new(ErrorCode::Unknown, "PDF reports are not available on this system yet."))
}
