import React from 'react';
import { Dimensions, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTaskDraft } from '@mindwtr/core/task-draft';

import { TaskEditFormTab } from './TaskEditFormTab';
import { ChecklistDragScrollContext } from './use-checklist-handle-drag';

const mockScrollTo = vi.hoisted(() => vi.fn());
const mockFindNodeHandle = vi.hoisted(() => vi.fn(() => 9001));
const mockMeasureInWindow = vi.hoisted(() => vi.fn());

vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  const ReactModule = await import('react');
  return {
    ...actual,
    findNodeHandle: mockFindNodeHandle,
    LayoutAnimation: { configureNext: vi.fn(), Presets: {} },
    ScrollView: ReactModule.forwardRef((props: any, ref) => {
      ReactModule.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }));
      return ReactModule.createElement('ScrollView', props, props.children);
    }),
    UIManager: {
      ...((actual as any).UIManager ?? {}),
      measureInWindow: mockMeasureInWindow,
    },
  };
});

vi.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default: (props: any) => React.createElement('DateTimePicker', props, props.children),
}));

vi.mock('@/hooks/use-theme-colors', () => ({
  useThemeColors: () => ({
    border: '#333',
    secondaryText: '#aaa',
    text: '#fff',
    tint: '#3b82f6',
  }),
}));

vi.mock('@/contexts/language-context', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}));

const originalPlatformOs = Platform.OS;
const baseDraft = createTaskDraft({
  id: 'task-1',
  title: 'Task',
  status: 'next',
  tags: [],
  contexts: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const setPlatform = (os: typeof Platform.OS) => {
  Object.defineProperty(Platform, 'OS', {
    configurable: true,
    value: os,
  });
};

const baseProps = {
  t: (key: string) => key,
  tc: {
    bg: '#000',
    cardBg: '#111',
    taskItemBg: '#111',
    inputBg: '#111',
    filterBg: '#222',
    border: '#333',
    text: '#fff',
    secondaryText: '#aaa',
    icon: '#aaa',
    tint: '#3b82f6',
    onTint: '#fff',
    tabIconDefault: '#aaa',
    tabIconSelected: '#3b82f6',
    danger: '#ef4444',
    success: '#10b981',
    warning: '#f59e0b',
  },
  styles: {
    tabPage: {},
    content: {},
    contentContainer: { paddingBottom: 32, flexGrow: 1 },
    formGroup: {},
    label: {},
    input: {},
    aiRow: {},
    aiButton: {},
    aiButtonText: {},
    aiWorking: {},
    aiWorkingText: {},
    copilotPill: {},
    copilotChipRow: {},
    copilotChip: {},
    copilotApplyAll: {},
    copilotText: {},
    copilotHint: {},
    emptySectionHint: {},
    emptySectionHintText: {},
  },
  inputStyle: {},
  attachments: [],
  checklist: [],
  draft: baseDraft,
  aiEnabled: false,
  isAIWorking: false,
  handleAIClarify: vi.fn(),
  handleAIBreakdown: vi.fn(),
  pendingCopilotParts: [],
  applyCopilotPart: vi.fn(),
  applyCopilotSuggestion: vi.fn(),
  copilotContext: undefined,
  copilotEstimate: undefined,
  copilotTags: [],
  timeEstimatesEnabled: true,
  renderField: vi.fn(),
  basicFields: [],
  schedulingFields: [],
  organizationFields: [],
  detailsFields: [],
  sectionOpenDefaults: {
    basic: true,
    scheduling: false,
    organization: false,
    details: false,
  },
  showDatePicker: null,
  pendingStartDate: null,
  pendingDueDate: null,
  getSafePickerDateValue: vi.fn(() => new Date('2025-01-01T00:00:00.000Z')),
  onDateChange: vi.fn(),
  containerWidth: 390,
  textDirectionStyle: {},
  titleDraft: 'Task',
  onTitleDraftChange: vi.fn(),
};

const findScrollContainer = (tree: ReturnType<typeof create>) =>
  tree.root.findByType(ScrollView);

describe('TaskEditFormTab keyboard handling', () => {
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: originalPlatformOs,
    });
    vi.restoreAllMocks();
    mockScrollTo.mockReset();
    mockFindNodeHandle.mockClear();
    mockMeasureInWindow.mockReset();
  });

  it('removes the entire Focus button when the Reference editor supplies no star', () => {
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<TaskEditFormTab {...baseProps} draft={{ ...baseDraft, status: 'reference' }} />);
    });
    expect(tree.root.findAllByProps({ testID: 'task-edit-focus-star' })).toHaveLength(0);
    expect(tree.root.findAll((node) => node.props.accessibilityLabel === 'Editor layout help').length).toBeGreaterThan(0);
    act(() => tree.unmount());
  });

  it('hides the inactive form and all descendants from accessibility', () => {
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<TaskEditFormTab {...baseProps} accessibilityHidden />);
    });

    expect(tree.root.findAllByType(View)[0]?.props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
  });

  it('creates and assigns a Someday section from a Someday draft', async () => {
    const onSomedaySectionChange = vi.fn();
    const onCreateSomedaySection = vi.fn().mockResolvedValue('career');
    const somedayDraft = createTaskDraft({
      id: 'someday-task',
      title: 'Read DDIA',
      status: 'someday',
      tags: [],
      contexts: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          draft={somedayDraft}
          somedaySections={[{ id: 'books', title: 'Books to read', order: 0 }]}
          onSomedaySectionChange={onSomedaySectionChange}
          onCreateSomedaySection={onCreateSomedaySection}
        />
      );
    });

    act(() => {
      tree.root.findByProps({ accessibilityLabel: 'Books to read' }).props.onPress();
    });
    expect(onSomedaySectionChange).toHaveBeenCalledWith('books');

    act(() => {
      tree.root.findByProps({ accessibilityLabel: '+ New section…' }).props.onPress();
    });
    act(() => {
      tree.root.findByProps({ accessibilityLabel: 'Section name' }).props.onChangeText('Career ideas');
    });
    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'common.save' }).props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onCreateSomedaySection).toHaveBeenCalledWith('Career ideas');
    expect(onSomedaySectionChange).toHaveBeenCalledWith('career');
  });

  it('does not render collapsible sections that have no fields', () => {
    const renderField = vi.fn((fieldId: string) => React.createElement('Field', { fieldId }));

    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          renderField={renderField}
          schedulingFields={[]}
          organizationFields={['project' as any]}
          detailsFields={[]}
        />
      );
    });

    const sectionHeaders = (label: string) => tree.root.findAll(
      (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label
    );

    expect(sectionHeaders('taskEdit.scheduling')).toHaveLength(0);
    expect(sectionHeaders('taskEdit.organization').length).toBeGreaterThan(0);
    expect(sectionHeaders('taskEdit.details')).toHaveLength(0);
    expect(renderField).toHaveBeenCalledWith('project');
  });

  it('adds an iOS keyboard bottom inset so focused lower inputs can scroll above the keyboard', () => {
    setPlatform('ios');
    vi.spyOn(Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 800,
      scale: 3,
      fontScale: 1,
    });
    const listeners = new Map<string, (event?: unknown) => void>();
    vi.spyOn(Keyboard, 'addListener').mockImplementation(((eventName: string, listener: (event?: unknown) => void) => {
      listeners.set(eventName, listener);
      return { remove: () => listeners.delete(eventName) };
    }) as any);

    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<TaskEditFormTab {...baseProps} />);
    });

    expect(tree.root.findByType(KeyboardAvoidingView).props.behavior).toBeUndefined();
    expect(findScrollContainer(tree).props.keyboardDismissMode).toBe('interactive');
    expect(listeners.has('keyboardWillShow')).toBe(true);
    expect(listeners.has('keyboardWillChangeFrame')).toBe(true);
    expect(listeners.has('keyboardWillHide')).toBe(true);

    act(() => {
      listeners.get('keyboardWillShow')?.({ endCoordinates: { screenY: 500 } });
    });

    expect(findScrollContainer(tree).props.contentContainerStyle).toEqual(
      expect.arrayContaining([expect.objectContaining({ paddingBottom: 332 })])
    );

    act(() => {
      listeners.get('keyboardWillHide')?.();
    });

    expect(findScrollContainer(tree).props.contentContainerStyle).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ paddingBottom: 332 })])
    );
  });

  it('keeps Android height-based keyboard avoidance', () => {
    setPlatform('android');
    vi.spyOn(Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 800,
      scale: 3,
      fontScale: 1,
    });
    const listeners = new Map<string, (event?: unknown) => void>();
    vi.spyOn(Keyboard, 'addListener').mockImplementation(((eventName: string, listener: (event?: unknown) => void) => {
      listeners.set(eventName, listener);
      return { remove: () => listeners.delete(eventName) };
    }) as any);

    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<TaskEditFormTab {...baseProps} />);
    });

    expect(tree.root.findByType(KeyboardAvoidingView).props.behavior).toBe('height');
    expect(findScrollContainer(tree).props.keyboardDismissMode).toBe('none');
    expect(findScrollContainer(tree).props.scrollsChildToFocus).toBe(false);
    expect(listeners.has('keyboardDidShow')).toBe(true);
    expect(listeners.has('keyboardDidChangeFrame')).toBe(true);
    expect(listeners.has('keyboardDidHide')).toBe(true);

    act(() => {
      listeners.get('keyboardDidShow')?.({ endCoordinates: { screenY: 520 } });
    });

    expect(findScrollContainer(tree).props.contentContainerStyle).toEqual(
      expect.arrayContaining([expect.objectContaining({ paddingBottom: 312 })])
    );
  });

  it('locks form scrolling and forwards handle contact to the pager until cancellation', () => {
    const onChecklistDragChange = vi.fn();
    function DragHandle() {
      const scroll = React.useContext(ChecklistDragScrollContext);
      return <View testID="drag-contact" onTouchStart={() => scroll?.begin()} onTouchCancel={() => scroll?.end()} />;
    }
    let tree!: ReturnType<typeof create>;
    act(() => { tree = create(<TaskEditFormTab {...baseProps} onChecklistDragChange={onChecklistDragChange}
      basicFields={['checklist']} renderField={() => <DragHandle />} />); });
    const handle = tree.root.findByProps({ testID: 'drag-contact' });
    act(() => handle.props.onTouchStart());
    expect(findScrollContainer(tree).props.scrollEnabled).toBe(false);
    expect(findScrollContainer(tree).props.removeClippedSubviews).toBe(false);
    expect(onChecklistDragChange).toHaveBeenLastCalledWith(true);
    act(() => handle.props.onTouchCancel());
    expect(findScrollContainer(tree).props.scrollEnabled).toBe(true);
    expect(onChecklistDragChange).toHaveBeenLastCalledWith(false);
  });

  it('tracks title focus without forcing fallback scrolling when no native handle is reported', () => {
    const onTitleInputFocusChange = vi.fn();
    const onInputFocusTracked = vi.fn();
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          onInputFocusTracked={onInputFocusTracked}
          onTitleInputFocusChange={onTitleInputFocusChange}
        />
      );
    });

    const titleInput = tree.root.findAllByType(TextInput)[0];

    act(() => {
      titleInput.props.onFocus({ nativeEvent: {} });
    });

    expect(onInputFocusTracked).toHaveBeenCalledWith(undefined);
    expect(onTitleInputFocusChange).toHaveBeenCalledWith(true);

    act(() => {
      titleInput.props.onBlur();
    });

    expect(onTitleInputFocusChange).toHaveBeenCalledWith(false);
  });

  it('wraps the title across lines and strips newlines from pasted titles', () => {
    const onTitleDraftChange = vi.fn();
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab {...baseProps} onTitleDraftChange={onTitleDraftChange} />
      );
    });

    const titleInput = tree.root.findAllByType(TextInput)[0];
    expect(titleInput.props.multiline).toBe(true);

    act(() => {
      titleInput.props.onChangeText('line one\nline two');
    });

    expect(onTitleDraftChange).toHaveBeenCalledWith('line one line two');
  });

  it('does not schedule measured scrolling when the title input reports a native handle', () => {
    setPlatform('ios');
    const onTitleInputFocusChange = vi.fn();
    const onInputFocusTracked = vi.fn();
    const requestAnimationFrameSpy = vi.spyOn(globalThis, 'requestAnimationFrame');
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          onInputFocusTracked={onInputFocusTracked}
          onTitleInputFocusChange={onTitleInputFocusChange}
        />
      );
    });

    requestAnimationFrameSpy.mockClear();

    const titleInput = tree.root.findAllByType(TextInput)[0];

    act(() => {
      titleInput.props.onFocus({ nativeEvent: { target: 42 } });
    });

    expect(onInputFocusTracked).toHaveBeenCalledWith(undefined);
    expect(onTitleInputFocusChange).toHaveBeenCalledWith(true);
    expect(requestAnimationFrameSpy).not.toHaveBeenCalled();
  });

  it('does not run measured Android scrolling before keyboard metrics settle', () => {
    setPlatform('android');
    const registeredHandlers: Array<((targetInput?: number | string) => void) | null> = [];
    const requestAnimationFrameSpy = vi.spyOn(globalThis, 'requestAnimationFrame');
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          registerScrollToEnd={(handler) => {
            registeredHandlers.push(handler);
          }}
        />
      );
    });

    requestAnimationFrameSpy.mockClear();

    act(() => {
      registeredHandlers.at(-1)?.(42);
    });

    expect(requestAnimationFrameSpy).not.toHaveBeenCalled();
    expect(tree.root.findByType(KeyboardAvoidingView).props.behavior).toBe('height');
  });

  it('does not auto-scroll Android upward from stale focused-input measurements', () => {
    setPlatform('android');
    vi.spyOn(Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 800,
      scale: 3,
      fontScale: 1,
    });
    const listeners = new Map<string, (event?: unknown) => void>();
    vi.spyOn(Keyboard, 'addListener').mockImplementation(((eventName: string, listener: (event?: unknown) => void) => {
      listeners.set(eventName, listener);
      return { remove: () => listeners.delete(eventName) };
    }) as any);
    mockFindNodeHandle.mockReturnValue(9001);
    mockMeasureInWindow.mockImplementation(((handle: number, callback: any) => {
      if (handle === 42) {
        callback(0, 260, 320, 40);
        return;
      }
      callback(0, 300, 390, 600);
    }) as any);
    const requestAnimationFrameSpy = vi
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation(((callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      }) as any);
    const registeredHandlers: Array<((targetInput?: number | string) => void) | null> = [];
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          registerScrollToEnd={(handler) => {
            registeredHandlers.push(handler);
          }}
        />
      );
    });

    mockScrollTo.mockClear();
    requestAnimationFrameSpy.mockClear();

    act(() => {
      findScrollContainer(tree).props.onScroll({ nativeEvent: { contentOffset: { y: 420 } } });
      listeners.get('keyboardDidShow')?.({ endCoordinates: { screenY: 520 } });
      registeredHandlers.at(-1)?.(42);
    });

    expect(requestAnimationFrameSpy).toHaveBeenCalled();
    expect(mockMeasureInWindow).toHaveBeenCalled();
    expect(mockScrollTo).not.toHaveBeenCalled();
  });

  it('scrolls Android focused inputs by the measured overlap with the keyboard', () => {
    setPlatform('android');
    vi.spyOn(Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 800,
      scale: 3,
      fontScale: 1,
    });
    const listeners = new Map<string, (event?: unknown) => void>();
    vi.spyOn(Keyboard, 'addListener').mockImplementation(((eventName: string, listener: (event?: unknown) => void) => {
      listeners.set(eventName, listener);
      return { remove: () => listeners.delete(eventName) };
    }) as any);
    mockFindNodeHandle.mockReturnValue(9001);
    const targetY = 700;
    const targetH = 60;
    const scrollY = 0;
    const scrollH = 800;
    const keyboardTop = 520;
    mockMeasureInWindow.mockImplementation(((handle: number, callback: any) => {
      if (handle === 42) {
        callback(0, targetY, 320, targetH);
        return;
      }
      callback(0, scrollY, 390, scrollH);
    }) as any);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    }) as any);
    const registeredHandlers: Array<((targetInput?: number | string) => void) | null> = [];
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          registerScrollToEnd={(handler) => {
            registeredHandlers.push(handler);
          }}
        />
      );
    });
    mockScrollTo.mockClear();

    act(() => {
      findScrollContainer(tree).props.onScroll({ nativeEvent: { contentOffset: { y: 420 } } });
      registeredHandlers.at(-1)?.(42);
    });

    expect(mockScrollTo).not.toHaveBeenCalled();

    act(() => {
      listeners.get('keyboardDidShow')?.({ endCoordinates: { screenY: keyboardTop } });
      registeredHandlers.at(-1)?.(42);
    });

    const visibleBottom = Math.min(scrollY + scrollH, keyboardTop);
    const visibleTop = scrollY;
    const visibleHeight = visibleBottom - visibleTop;
    const bottomClearance = visibleHeight * 0.18;
    const measuredOverlap = (targetY + targetH) - (visibleBottom - bottomClearance);
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 420 + measuredOverlap, animated: false });
  });

  it('replays a deferred Android focus scroll once the keyboard shows (#921)', () => {
    setPlatform('android');
    vi.spyOn(Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 800,
      scale: 3,
      fontScale: 1,
    });
    const listeners = new Map<string, (event?: unknown) => void>();
    vi.spyOn(Keyboard, 'addListener').mockImplementation(((eventName: string, listener: (event?: unknown) => void) => {
      listeners.set(eventName, listener);
      return { remove: () => listeners.delete(eventName) };
    }) as any);
    mockFindNodeHandle.mockReturnValue(9001);
    const targetY = 700;
    const targetH = 60;
    const scrollY = 0;
    const scrollH = 800;
    const keyboardTop = 520;
    mockMeasureInWindow.mockImplementation(((handle: number, callback: any) => {
      if (handle === 42) {
        callback(0, targetY, 320, targetH);
        return;
      }
      callback(0, scrollY, 390, scrollH);
    }) as any);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    }) as any);
    const registeredHandlers: Array<((targetInput?: number | string) => void) | null> = [];
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          registerScrollToEnd={(handler) => {
            registeredHandlers.push(handler);
          }}
        />
      );
    });
    mockScrollTo.mockClear();


    act(() => {
      findScrollContainer(tree).props.onScroll({ nativeEvent: { contentOffset: { y: 420 } } });
      registeredHandlers.at(-1)?.(42);
    });
    expect(mockScrollTo).not.toHaveBeenCalled();


    act(() => {
      listeners.get('keyboardDidShow')?.({ endCoordinates: { screenY: keyboardTop } });
    });

    const visibleBottom = Math.min(scrollY + scrollH, keyboardTop);
    const visibleHeight = visibleBottom - scrollY;
    const bottomClearance = visibleHeight * 0.18;
    const measuredOverlap = (targetY + targetH) - (visibleBottom - bottomClearance);
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 420 + measuredOverlap, animated: false });


    mockScrollTo.mockClear();
    act(() => {
      listeners.get('keyboardDidHide')?.();
      listeners.get('keyboardDidShow')?.({ endCoordinates: { screenY: keyboardTop } });
    });
    expect(mockScrollTo).not.toHaveBeenCalled();
  });

  it('caps the reveal for a tall input so its top stays visible instead of scrolling its full height (#921)', () => {
    setPlatform('android');
    vi.spyOn(Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 800,
      scale: 3,
      fontScale: 1,
    });
    const listeners = new Map<string, (event?: unknown) => void>();
    vi.spyOn(Keyboard, 'addListener').mockImplementation(((eventName: string, listener: (event?: unknown) => void) => {
      listeners.set(eventName, listener);
      return { remove: () => listeners.delete(eventName) };
    }) as any);
    mockFindNodeHandle.mockReturnValue(9001);
    const targetY = 700;
    const targetH = 400;
    const scrollY = 0;
    const scrollH = 800;
    const keyboardTop = 520;
    mockMeasureInWindow.mockImplementation(((handle: number, callback: any) => {
      if (handle === 42) {
        callback(0, targetY, 320, targetH);
        return;
      }
      callback(0, scrollY, 390, scrollH);
    }) as any);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    }) as any);
    const registeredHandlers: Array<((targetInput?: number | string) => void) | null> = [];
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          registerScrollToEnd={(handler) => {
            registeredHandlers.push(handler);
          }}
        />
      );
    });
    mockScrollTo.mockClear();

    act(() => {
      findScrollContainer(tree).props.onScroll({ nativeEvent: { contentOffset: { y: 420 } } });
      listeners.get('keyboardDidShow')?.({ endCoordinates: { screenY: keyboardTop } });
      registeredHandlers.at(-1)?.(42);
    });

    const visibleHeight = keyboardTop - scrollY;
    const bottomClearance = visibleHeight * 0.18;
    const reveal = Math.min(targetH, visibleHeight * 0.4);
    const cappedOverlap = (targetY + reveal) - (keyboardTop - bottomClearance);
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 420 + cappedOverlap, animated: false });

    const uncappedOverlap = (targetY + targetH) - (keyboardTop - bottomClearance);
    expect(mockScrollTo).not.toHaveBeenCalledWith({ y: 420 + uncappedOverlap, animated: false });
  });

  it('ignores stale string keyboard targets instead of applying a fixed Android scroll', () => {
    setPlatform('android');
    vi.spyOn(Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 800,
      scale: 3,
      fontScale: 1,
    });
    const listeners = new Map<string, (event?: unknown) => void>();
    vi.spyOn(Keyboard, 'addListener').mockImplementation(((eventName: string, listener: (event?: unknown) => void) => {
      listeners.set(eventName, listener);
      return { remove: () => listeners.delete(eventName) };
    }) as any);
    const registeredHandlers: Array<((targetInput?: number | string) => void) | null> = [];
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          registerScrollToEnd={(handler) => {
            registeredHandlers.push(handler);
          }}
        />
      );
    });

    act(() => {
      findScrollContainer(tree).props.onScroll({ nativeEvent: { contentOffset: { y: 120 } } });
      registeredHandlers.at(-1)?.('description-end-keyboard-scroll');
    });

    expect(mockScrollTo).not.toHaveBeenCalled();

    act(() => {
      listeners.get('keyboardDidShow')?.({ endCoordinates: { screenY: 520 } });
      registeredHandlers.at(-1)?.('description-end-keyboard-scroll');
    });

    expect(mockMeasureInWindow).not.toHaveBeenCalled();
    expect(mockScrollTo).not.toHaveBeenCalled();
  });

  it('renders a configured mobile location field in the details section', () => {
    const renderField = vi.fn((fieldId) => (
      <TextInput accessibilityLabel={fieldId} value={`field:${fieldId}`} />
    ));
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          detailsFields={['location']}
          renderField={renderField}
          sectionOpenDefaults={{ ...baseProps.sectionOpenDefaults, details: true }}
        />
      );
    });

    const inputs = tree.root.findAllByType(TextInput);
    const locationInput = inputs.find((input) => input.props.accessibilityLabel === 'location');

    expect(locationInput?.props.value).toBe('field:location');
    expect(renderField).toHaveBeenCalledWith('location');
  });

  it('keeps empty detail fields collapsed by default', () => {
    const renderField = vi.fn((fieldId) => (
      <TextInput accessibilityLabel={fieldId} value={`field:${fieldId}`} />
    ));
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          detailsFields={['description', 'checklist']}
          renderField={renderField}
        />
      );
    });

    const detailsHeader = tree.root.findAllByType(Pressable)
      .find((pressable) => pressable.props.accessibilityLabel === 'taskEdit.details');
    const renderedInputs = tree.root.findAllByType(TextInput);

    expect(detailsHeader?.props.accessibilityState).toMatchObject({ expanded: false });
    expect(renderedInputs.some((input) => input.props.accessibilityLabel === 'description')).toBe(false);
    expect(renderedInputs.some((input) => input.props.accessibilityLabel === 'checklist')).toBe(false);
  });

  it('opens details when a collapsed detail section contains task data', () => {
    const renderField = vi.fn((fieldId) => (
      <TextInput accessibilityLabel={fieldId} value={`field:${fieldId}`} />
    ));
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          draft={{ ...baseProps.draft, description: 'Notes' }}
          detailsFields={['description']}
          renderField={renderField}
        />
      );
    });

    const detailsHeader = tree.root.findAllByType(Pressable)
      .find((pressable) => pressable.props.accessibilityLabel === 'taskEdit.details');

    expect(detailsHeader?.props.accessibilityState).toMatchObject({ expanded: true });
    expect(renderField).toHaveBeenCalledWith('description');
  });

  it('opens filled sections when the task draft loads after the editor opens', () => {
    const renderField = vi.fn((fieldId) => (
      <TextInput accessibilityLabel={fieldId} value={`field:${fieldId}`} />
    ));
    const sectionProps: React.ComponentProps<typeof TaskEditFormTab> = {
      ...baseProps,
      formResetKey: 'task-1:open',
      schedulingFields: ['startTime'],
      organizationFields: ['contexts', 'tags'],
      detailsFields: ['description'],
      renderField,
    };
    const loadedDraft = {
      ...baseProps.draft,
      startTime: '2026-12-01',
      contexts: '@home',
      tags: '#reno',
      description: 'Compare samples',
    };
    const sectionExpanded = (tree: ReturnType<typeof create>, title: string) => tree.root.findAllByType(Pressable)
      .find((pressable) => pressable.props.accessibilityLabel === title)?.props.accessibilityState?.expanded;
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(<TaskEditFormTab {...sectionProps} draft={null} />);
    });
    act(() => {
      tree.update(<TaskEditFormTab {...sectionProps} draft={loadedDraft} />);
    });

    expect(sectionExpanded(tree, 'taskEdit.scheduling')).toBe(true);
    expect(sectionExpanded(tree, 'taskEdit.organization')).toBe(true);
    expect(sectionExpanded(tree, 'taskEdit.details')).toBe(true);

    act(() => {
      tree.root.findAllByType(Pressable)
        .find((pressable) => pressable.props.accessibilityLabel === 'taskEdit.organization')
        ?.props.onPress();
    });
    act(() => {
      tree.update(<TaskEditFormTab {...sectionProps} draft={{ ...loadedDraft, tags: '#reno, #kitchen' }} />);
    });

    expect(sectionExpanded(tree, 'taskEdit.organization')).toBe(false);
    expect(sectionExpanded(tree, 'taskEdit.details')).toBe(true);
  });
});

describe('TaskEditFormTab copilot chips', () => {
  const findButton = (tree: ReturnType<typeof create>, label: string) => tree.root.findAll(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label
  )[0];

  const pendingParts = [
    { kind: 'context' as const, value: '@phone' },
    { kind: 'timeEstimate' as const, value: '15min' },
    { kind: 'tag' as const, value: '#health' },
  ];

  it('applies one suggested part per chip, and the rest through apply all (#1022)', () => {
    const applyCopilotPart = vi.fn();
    const applyCopilotSuggestion = vi.fn();
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          aiEnabled
          pendingCopilotParts={pendingParts}
          applyCopilotPart={applyCopilotPart}
          applyCopilotSuggestion={applyCopilotSuggestion}
        />
      );
    });

    act(() => {
      findButton(tree, '#health').props.onPress();
    });
    expect(applyCopilotPart).toHaveBeenCalledTimes(1);
    expect(applyCopilotPart).toHaveBeenCalledWith({ kind: 'tag', value: '#health' });
    expect(applyCopilotSuggestion).not.toHaveBeenCalled();

    act(() => {
      findButton(tree, 'copilot.applyAll').props.onPress();
    });
    expect(applyCopilotSuggestion).toHaveBeenCalledTimes(1);
  });

  it('keeps the unapplied part suggestible beside the applied summary', () => {
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          aiEnabled
          pendingCopilotParts={[{ kind: 'timeEstimate', value: '15min' }]}
          copilotContext="@phone"
        />
      );
    });

    expect(findButton(tree, '15min')).toBeTruthy();
    expect(findButton(tree, '@phone')).toBeUndefined();

    expect(findButton(tree, 'copilot.applyAll')).toBeUndefined();
    expect(JSON.stringify(tree.toJSON())).toContain('copilot.applied');
  });

  it('spaces every applied part in the summary', () => {
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(
        <TaskEditFormTab
          {...baseProps}
          aiEnabled
          copilotContext="@phone"
          copilotEstimate="15min"
          copilotTags={['#health', '#errand']}
        />
      );
    });

    const texts = tree.root.findAll((node) => String(node.type) === 'Text')
      .map((node) => node.children.filter((child) => typeof child === 'string').join(''));
    expect(texts.filter((text) => text.startsWith('copilot.applied'))).toEqual(['copilot.applied @phone 15min #health #errand']);
  });
});
