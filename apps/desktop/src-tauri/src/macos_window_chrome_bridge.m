#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#import <stdbool.h>

static const void *MindwtrTitleBarContentsHiddenKey = &MindwtrTitleBarContentsHiddenKey;
static const void *MindwtrTitleBarFullScreenObserversKey = &MindwtrTitleBarFullScreenObserversKey;

static void mindwtr_apply_title_bar_contents(NSWindow *window) {
    BOOL hidden = [objc_getAssociatedObject(window, MindwtrTitleBarContentsHiddenKey) boolValue];
    for (NSNumber *button in @[@(NSWindowCloseButton), @(NSWindowMiniaturizeButton), @(NSWindowZoomButton)]) {
        [[window standardWindowButton:(NSWindowButton)button.integerValue] setHidden:hidden];
    }
    window.titleVisibility = hidden ? NSWindowTitleHidden : NSWindowTitleVisible;
}

static void mindwtr_reapply_title_bar_contents_after_full_screen(NSWindow *window) {
    if (objc_getAssociatedObject(window, MindwtrTitleBarFullScreenObserversKey) != nil) {
        return;
    }
    NSMutableArray *observers = [NSMutableArray array];
    __weak NSWindow *weakWindow = window;
    for (NSNotificationName name in @[NSWindowDidEnterFullScreenNotification, NSWindowDidExitFullScreenNotification]) {
        id observer = [[NSNotificationCenter defaultCenter]
            addObserverForName:name
                        object:window
                         queue:[NSOperationQueue mainQueue]
                    usingBlock:^(__unused NSNotification *notification) {
                        dispatch_async(dispatch_get_main_queue(), ^{
                            NSWindow *observed = weakWindow;
                            if (observed != nil) {
                                mindwtr_apply_title_bar_contents(observed);
                            }
                        });
                    }];
        [observers addObject:observer];
    }
    objc_setAssociatedObject(window, MindwtrTitleBarFullScreenObserversKey, observers, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

bool mindwtr_macos_set_title_bar_contents_hidden(void *ns_window, bool hidden) {
    if (ns_window == NULL) {
        return false;
    }
    NSWindow *window = (__bridge NSWindow *)ns_window;
    dispatch_block_t apply = ^{
        objc_setAssociatedObject(window, MindwtrTitleBarContentsHiddenKey, @(hidden), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        mindwtr_reapply_title_bar_contents_after_full_screen(window);
        mindwtr_apply_title_bar_contents(window);
    };
    if ([NSThread isMainThread]) {
        apply();
    } else {
        dispatch_async(dispatch_get_main_queue(), apply);
    }
    return true;
}
