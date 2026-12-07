use crate::windows_widget_bindings::{
    IWidgetProvider, IWidgetProvider_Impl, WidgetActionInvokedArgs, WidgetContext,
    WidgetContextChangedArgs, WidgetManager, WidgetSize, WidgetUpdateRequestOptions,
};
use crate::windows_widget_card::{
    widgets_board_action_link, widgets_board_card_data_for_lock_state, WidgetsBoardSize,
    WIDGETS_BOARD_CARD_TEMPLATE,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::OnceLock;
use windows::core::{implement, IUnknown, Interface, Ref, Result, BOOL, GUID, HSTRING};
use windows::Win32::Foundation::{CLASS_E_NOAGGREGATION, E_POINTER};
use windows::Win32::System::Com::{
    CoAddRefServerProcess, CoInitializeEx, CoRegisterClassObject, CoReleaseServerProcess,
    CoRevokeClassObject, IClassFactory, IClassFactory_Impl, CLSCTX_LOCAL_SERVER,
    COINIT_MULTITHREADED, REGCLS_MULTIPLEUSE,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY, SW_SHOWNORMAL};

pub(crate) struct WidgetsBoardProviderHost {
    pub(crate) payload_path: PathBuf,
    pub(crate) is_app_lock_enabled: fn() -> bool,
    pub(crate) record_release_check: fn(&str),
}

static PROVIDER_HOST: OnceLock<WidgetsBoardProviderHost> = OnceLock::new();
static SERVER_RELEASED: OnceLock<Sender<()>> = OnceLock::new();
static ACTIVATION_RECORDED: AtomicBool = AtomicBool::new(false);
static DELIVERY_RECORDED: AtomicBool = AtomicBool::new(false);

fn board_size(size: WidgetSize) -> WidgetsBoardSize {
    match size {
        WidgetSize::Small => WidgetsBoardSize::Small,
        WidgetSize::Large => WidgetsBoardSize::Large,
        _ => WidgetsBoardSize::Medium,
    }
}

fn deliver_card(
    widget_id: &HSTRING,
    size: WidgetsBoardSize,
    payload_json: Option<&str>,
    app_lock_active: bool,
) -> Result<()> {
    let options = WidgetUpdateRequestOptions::CreateInstance(widget_id)?;
    options.SetTemplate(&HSTRING::from(WIDGETS_BOARD_CARD_TEMPLATE))?;
    options.SetData(&HSTRING::from(widgets_board_card_data_for_lock_state(
        payload_json,
        size,
        app_lock_active,
    )))?;
    WidgetManager::GetDefault()?.UpdateWidget(&options)
}

pub(crate) fn update_pinned_widgets(payload_json: &str) -> Result<usize> {
    let app_lock_active = crate::app_lock::is_enabled() || crate::app_lock::is_locked();
    let infos = WidgetManager::GetDefault()?.GetWidgetInfos()?;
    let mut delivered = 0;
    for info in infos.iter().flatten() {
        let context = info.WidgetContext()?;
        deliver_card(
            &context.Id()?,
            board_size(context.Size()?),
            Some(payload_json),
            app_lock_active,
        )?;
        delivered += 1;
    }
    Ok(delivered)
}

fn record_release_check(message: &str) {
    if let Some(host) = PROVIDER_HOST.get() {
        (host.record_release_check)(message);
    }
}

fn record_once(flag: &AtomicBool, message: &str) {
    if !flag.swap(true, Ordering::Relaxed) {
        record_release_check(message);
    }
}

fn deliver_from_saved_payload(context: &WidgetContext) -> Result<WidgetsBoardSize> {
    let size = board_size(context.Size()?);
    let app_lock_active = PROVIDER_HOST
        .get()
        .is_some_and(|host| (host.is_app_lock_enabled)());
    let payload_json = if app_lock_active {
        None
    } else {
        PROVIDER_HOST
            .get()
            .and_then(|host| std::fs::read_to_string(&host.payload_path).ok())
    };
    deliver_card(
        &context.Id()?,
        size,
        payload_json.as_deref(),
        app_lock_active,
    )?;
    let size_label = size.label();
    let diagnostic = format!(
        "Windows Widgets Board card delivered \
         extra.releaseCheck=v1.4.0/windows-widgets-board source=provider size={size_label}"
    );
    log::info!("{diagnostic}");
    record_once(&DELIVERY_RECORDED, &diagnostic);
    Ok(size)
}

fn open_link(link: &str) -> bool {
    let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    let instance = unsafe {
        ShellExecuteW(
            None,
            &HSTRING::from("open"),
            &HSTRING::from(link),
            None,
            None,
            SW_SHOWNORMAL,
        )
    };
    instance.0 as isize > 32
}

#[implement(IWidgetProvider)]
struct WidgetsBoardProvider;

impl WidgetsBoardProvider {
    fn new() -> Self {
        unsafe { CoAddRefServerProcess() };
        Self
    }
}

impl Drop for WidgetsBoardProvider {
    fn drop(&mut self) {
        if unsafe { CoReleaseServerProcess() } == 0 {
            if let Some(released) = SERVER_RELEASED.get() {
                let _ = released.send(());
            }
        }
    }
}

impl IWidgetProvider_Impl for WidgetsBoardProvider_Impl {
    fn CreateWidget(&self, widget_context: Ref<'_, WidgetContext>) -> Result<()> {
        let size_label = deliver_from_saved_payload(widget_context.ok()?)?.label();
        let diagnostic = format!(
            "Windows Widgets Board widget created \
             extra.releaseCheck=v1.4.0/windows-widgets-board size={size_label}"
        );
        log::info!("{diagnostic}");
        record_release_check(&diagnostic);
        Ok(())
    }

    fn DeleteWidget(&self, _widget_id: &HSTRING, _custom_state: &HSTRING) -> Result<()> {
        Ok(())
    }

    fn OnActionInvoked(&self, action_invoked_args: Ref<'_, WidgetActionInvokedArgs>) -> Result<()> {
        let args = action_invoked_args.ok()?;
        let verb = args.Verb()?.to_string();
        let Some((action, link)) = widgets_board_action_link(&verb, &args.Data()?.to_string())
        else {
            return Ok(());
        };
        let action_label = action.label();
        let outcome = if open_link(&link) {
            "launched"
        } else {
            "failed"
        };
        let diagnostic = format!(
            "Windows Widgets Board action handled \
             extra.releaseCheck=v1.4.0/windows-widgets-board action={action_label} outcome={outcome}"
        );
        log::info!("{diagnostic}");
        record_release_check(&diagnostic);
        Ok(())
    }

    fn OnWidgetContextChanged(
        &self,
        context_changed_args: Ref<'_, WidgetContextChangedArgs>,
    ) -> Result<()> {
        let context = context_changed_args.ok()?.WidgetContext()?;
        deliver_from_saved_payload(&context).map(|_| ())
    }

    fn Activate(&self, widget_context: Ref<'_, WidgetContext>) -> Result<()> {
        let size_label = deliver_from_saved_payload(widget_context.ok()?)?.label();
        let diagnostic = format!(
            "Windows Widgets Board provider activated \
             extra.releaseCheck=v1.4.0/windows-widgets-board size={size_label}"
        );
        log::info!("{diagnostic}");
        record_once(&ACTIVATION_RECORDED, &diagnostic);
        Ok(())
    }

    fn Deactivate(&self, _widget_id: &HSTRING) -> Result<()> {
        Ok(())
    }
}

#[implement(IClassFactory)]
struct WidgetsBoardProviderFactory;

impl IClassFactory_Impl for WidgetsBoardProviderFactory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<'_, IUnknown>,
        iid: *const GUID,
        object: *mut *mut core::ffi::c_void,
    ) -> Result<()> {
        if object.is_null() {
            return Err(E_POINTER.into());
        }
        unsafe { *object = core::ptr::null_mut() };
        if !outer.is_null() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let provider: IWidgetProvider = WidgetsBoardProvider::new().into();
        unsafe { provider.query(iid, object).ok() }
    }

    fn LockServer(&self, _lock: BOOL) -> Result<()> {
        Ok(())
    }
}

pub(crate) fn serve_widgets_board_provider(host: WidgetsBoardProviderHost) -> Result<()> {
    let (released, server_released) = channel();
    let _ = SERVER_RELEASED.set(released);
    let _ = PROVIDER_HOST.set(host);
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
    let factory: IClassFactory = WidgetsBoardProviderFactory.into();
    let clsid = GUID::try_from(crate::windows_widget::WIDGETS_BOARD_PROVIDER_CLSID)?;
    let registration = unsafe {
        CoRegisterClassObject(&clsid, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE)?
    };
    let _ = server_released.recv();
    unsafe { CoRevokeClassObject(registration) }
}
