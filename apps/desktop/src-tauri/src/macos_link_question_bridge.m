#import <AppKit/AppKit.h>

typedef void (*MindwtrLinkAnswer)(void *context, int answer);

static const CGFloat MindwtrLinkAreaWidth = 440;
static const CGFloat MindwtrLinkAreaMaxHeight = 200;
static const unsigned short MindwtrEscapeKeyCode = 53;

static NSScrollView *mindwtr_link_area(NSString *link) {
    CGFloat scrollerWidth = [NSScroller scrollerWidthForControlSize:NSControlSizeRegular scrollerStyle:NSScrollerStyleLegacy];
    CGFloat textWidth = MindwtrLinkAreaWidth - scrollerWidth;
    NSTextView *text = [[NSTextView alloc] initWithFrame:NSMakeRect(0, 0, textWidth, 0)];
    NSMutableParagraphStyle *breakAnywhere = [[NSMutableParagraphStyle alloc] init];
    breakAnywhere.lineBreakMode = NSLineBreakByCharWrapping;
    [text.textStorage setAttributedString:[[NSAttributedString alloc]
        initWithString:link
            attributes:@{
                NSFontAttributeName: [NSFont monospacedSystemFontOfSize:NSFont.smallSystemFontSize weight:NSFontWeightRegular],
                NSForegroundColorAttributeName: NSColor.labelColor,
                NSParagraphStyleAttributeName: breakAnywhere,
            }]];
    text.editable = NO;
    text.selectable = NO;
    text.drawsBackground = NO;
    [text.layoutManager ensureLayoutForTextContainer:text.textContainer];
    CGFloat height = ceil([text.layoutManager usedRectForTextContainer:text.textContainer].size.height);
    text.frame = NSMakeRect(0, 0, textWidth, height);

    NSScrollView *area = [[NSScrollView alloc]
        initWithFrame:NSMakeRect(0, 0, MindwtrLinkAreaWidth, MIN(height, MindwtrLinkAreaMaxHeight))];
    area.drawsBackground = NO;
    area.hasVerticalScroller = height > MindwtrLinkAreaMaxHeight;
    area.scrollerStyle = NSScrollerStyleLegacy;
    area.documentView = text;
    return area;
}

void mindwtr_macos_ask_link(void *ns_window, const char *title, const char *link, const char *cancel,
                            const char *open, const char *always, MindwtrLinkAnswer answered, void *context) {
    NSWindow *window = (__bridge NSWindow *)ns_window;
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @(title);
    alert.accessoryView = mindwtr_link_area(@(link));
    NSButton *openButton = [alert addButtonWithTitle:@(open)];
    NSButton *alwaysButton = [alert addButtonWithTitle:@(always)];
    NSButton *cancelButton = [alert addButtonWithTitle:@(cancel)];
    openButton.keyEquivalent = @"";
    alwaysButton.keyEquivalent = @"";
    cancelButton.keyEquivalent = @"\r";
    NSWindow *question = alert.window;
    id escapeCancels = [NSEvent
        addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
                                     handler:^NSEvent *(NSEvent *event) {
        if (event.window != question || event.keyCode != MindwtrEscapeKeyCode) return event;
        [cancelButton performClick:nil];
        return nil;
    }];
    [alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse response) {
        [NSEvent removeMonitor:escapeCancels];
        answered(context, response == NSAlertFirstButtonReturn ? 1 : response == NSAlertSecondButtonReturn ? 2 : 0);
    }];
}
