import React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, Area, Project, Section, Task } from '@mindwtr/core';

const addTaskMock = vi.hoisted(() => vi.fn());
const updateTaskMock = vi.hoisted(() => vi.fn());
const setHighlightTaskMock = vi.hoisted(() => vi.fn());
const taskEditModalPropsSpy = vi.hoisted(() => vi.fn());
const bulkOrganizeModalPropsSpy = vi.hoisted(() => vi.fn());
const taskListHeaderPropsSpy = vi.hoisted(() => vi.fn());
const taskFilterSheetPropsSpy = vi.hoisted(() => vi.fn());
const taskListSelectionParamsSpy = vi.hoisted(() => vi.fn());
const flatListPropsSpy = vi.hoisted(() => vi.fn());
const flatListScrollToIndexMock = vi.hoisted(() => vi.fn());
const flatListScrollToOffsetMock = vi.hoisted(() => vi.fn());
const rowRenderSpy = vi.hoisted(() => vi.fn());
const navigationSetOptionsMock = vi.hoisted(() => vi.fn());
const mobileAreaFilterState = vi.hoisted(() => ({
  current: {
    areaById: new Map<string, Area>(),
    resolvedAreaFilter: { included: [] as string[], excluded: [] as string[] },
  },
}));
const taskListSelectionState = vi.hoisted(() => ({
  current: {
    bulkActionLabel: 'Move',
    bulkActionLoading: false,
    exitSelectionMode: vi.fn(),
    handleBatchAddTag: vi.fn(),
    handleBatchDelete: vi.fn(),
    handleBatchOrganize: vi.fn(),
    handleBatchMove: vi.fn(),
    handleBatchRemoveTags: vi.fn(),
    hasSelection: false,
    multiSelectedIds: new Set<string>(),
    rangeSelectMode: false,
    removableTagOptions: [] as string[],
    removeTagPickerVisible: false,
    selectedIdsArray: [] as string[],
    selectionMode: false,
    setRemoveTagPickerVisible: vi.fn(),
    setTagInput: vi.fn(),
    setTagModalVisible: vi.fn(),
    tagInput: '',
    tagModalVisible: false,
    toggleMultiSelect: vi.fn(),
    toggleRangeSelectMode: vi.fn(),
  },
}));

const projectFixture = vi.hoisted(() => ({
  id: 'project-1',
  title: 'Launch',
  color: '#2563eb',
  order: 0,
  status: 'active',
  tagIds: [],
  createdAt: '2026-06-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z',
}));

const project = projectFixture as Project;

const makeTask = (id: string, title: string, overrides: Partial<Task> = {}): Task => ({
  id,
  title,
  status: 'next',
  projectId: project.id,
  tags: [],
  contexts: [],
  createdAt: '2026-06-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z',
  ...overrides,
});

const storeState = vi.hoisted(() => ({
  tasks: [] as Task[],
  _allTasks: [] as Task[],
  projects: [projectFixture as Project],
  _allProjects: [projectFixture as Project],
  sections: [] as Section[],
  _allSections: [] as Section[],
  areas: [] as Area[],
  addTask: addTaskMock,
  updateTask: updateTaskMock,
  deleteTask: vi.fn(),
  restoreTask: vi.fn(),
  batchMoveTasks: vi.fn(),
  batchDeleteTasks: vi.fn(),
  batchUpdateTasks: vi.fn(),
  reorderProjectTasks: vi.fn(),
  reorderSections: vi.fn(),
  settings: {
    ai: { enabled: false },
    appearance: {},
    features: {},
  } as AppSettings,
  getDerivedState: vi.fn(() => ({
    focusedCount: storeState._allTasks.filter((task) => task.isFocusedToday).length,
  })),
  getFocusedCount: vi.fn(() => storeState._allTasks.filter((task) => task.isFocusedToday).length),
  updateSettings: vi.fn(),
  highlightTaskId: null as string | null,
  setHighlightTask: setHighlightTaskMock,
}));

vi.mock('react-native', () => ({
  FlatList: React.forwardRef(function MockFlatList(allProps: any, ref: any) {
    const { data, ListEmptyComponent, ListHeaderComponent, renderItem } = allProps;
    flatListPropsSpy(allProps);
    React.useImperativeHandle(ref, () => ({
      scrollToIndex: flatListScrollToIndexMock,
      scrollToOffset: flatListScrollToOffsetMock,
    }));
    return React.createElement(
      'FlatList',
      null,
      typeof ListHeaderComponent === 'function' ? React.createElement(ListHeaderComponent) : ListHeaderComponent,
      data?.length
        ? data.map((item: unknown, index: number) => renderItem?.({ item, index }))
        : (typeof ListEmptyComponent === 'function' ? React.createElement(ListEmptyComponent) : ListEmptyComponent),
    );
  }),
  Modal: ({ children, visible, ...props }: any) => (visible ? React.createElement('Modal', props, children) : null),

  Platform: { OS: 'android', select: (options: any) => options.android ?? options.default },
  Pressable: ({ children, onPress, ...props }: any) => React.createElement('Pressable', { ...props, onPress }, children),
  RefreshControl: () => null,
  ScrollView: ({ children, ...props }: any) => React.createElement('ScrollView', props, children),
  StyleSheet: { create: (styles: unknown) => styles },
  Switch: (props: any) => React.createElement('Switch', props),
  Text: ({ children, ...props }: any) => React.createElement('Text', props, children),

  TextInput: () => React.createElement('TextInput'),
  TouchableOpacity: ({ children, onPress, ...props }: any) => React.createElement('TouchableOpacity', { ...props, onPress }, children),
  View: ({ children, ...props }: any) => React.createElement('View', props, children),
  useWindowDimensions: () => ({ width: 390, height: 800 }),
}));

vi.mock('expo-router', () => ({
  router: { push: vi.fn() },
  useNavigation: () => ({ setOptions: navigationSetOptionsMock }),
}));

vi.mock('lucide-react-native', () => ({
  ArrowDown: () => null,
  ArrowUp: () => null,
  ChevronDown: () => null,
  ChevronRight: () => null,
  GripVertical: () => null,
  Plus: () => null,
  MoveVertical: () => null,
  X: () => null,
}));

vi.mock('react-native-draggable-flatlist', () => ({
  default: (props: any) => React.createElement('DraggableFlatList', props),
  NestableDraggableFlatList: (props: any) => React.createElement('NestableDraggableFlatList', props),
  ScaleDecorator: ({ children, ...props }: any) => React.createElement('ScaleDecorator', props, children),
}));


vi.mock('@mindwtr/core', async (importOriginal) => {
  const { mockCore } = await import('../test-support/mock-core');
  return mockCore(importOriginal as () => Promise<Record<string, unknown>>, () => storeState, {
    hasActiveFilterCriteria: vi.fn(() => false),
    matchesTask: vi.fn(() => true),
    parseSearchQuery: vi.fn(() => ({ filters: [], text: '' })),
    sortTasksBy: (tasks: Task[]) => tasks,
    splitCompletedTasks: (tasks: Task[]) => ({ activeTasks: tasks, completedTasks: [] }),
    taskMatchesFilterCriteria: vi.fn(() => true),
  });
});

vi.mock('./task-edit-modal', () => ({
  TaskEditModal: (props: any) => {
    taskEditModalPropsSpy(props);
    return React.createElement('TaskEditModal', props);
  },
}));

vi.mock('./ErrorBoundary', () => ({
  ErrorBoundary: ({ children }: any) => children,
}));

vi.mock('./list-empty-state', () => ({
  ListEmptyState: () => null,
}));

vi.mock('./swipeable-task-item', () => ({


  SwipeableTaskItem: (props: any) => {
    rowRenderSpy(props.task?.id);
    return React.createElement('SwipeableTaskItem', props);
  },
  readTaskRowRenderCount: () => 0,
}));

vi.mock('../contexts/theme-context', () => ({
  useTheme: () => ({ isDark: false }),
}));

vi.mock('../contexts/language-context', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) => ({
      'common.notice': 'Notice',
      'common.search': 'Search...',
      'filters.clear': 'Clear',
      'filters.noMatch': 'No tasks match these filters.',
      'list.noTasks': 'No tasks',
      'quickAdd.invalidDateCommand': 'Invalid date command',
      'search.title': 'Search',
    }[key] ?? key),
  }),
}));

vi.mock('@/hooks/use-theme-colors', () => {


  const themeColors = {
    bg: '#ffffff',
    border: '#d1d5db',
    cardBg: '#ffffff',
    danger: '#dc2626',
    filterBg: '#f8fafc',
    icon: '#64748b',
    inputBg: '#ffffff',
    onTint: '#ffffff',
    secondaryText: '#64748b',
    success: '#16a34a',
    tabIconDefault: '#64748b',
    tabIconSelected: '#2563eb',
    taskItemBg: '#ffffff',
    text: '#0f172a',
    tint: '#2563eb',
    warning: '#f59e0b',
  };
  return { useThemeColors: () => themeColors };
});

vi.mock('@/hooks/use-reduced-motion', () => ({
  useReducedMotion: () => false,
}));

vi.mock('@/hooks/use-mobile-area-filter', () => ({
  useMobileAreaFilter: () => mobileAreaFilterState.current,
}));

vi.mock('@/contexts/toast-context', () => ({
  ToastViewport: () => null,
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('@/components/PullSyncIndicator', () => ({
  PullSyncIndicator: () => null,
}));

vi.mock('@/hooks/use-manual-pull-sync', () => ({
  useManualPullSync: () => ({
    handleRefresh: vi.fn(),
    indicatorState: 'idle',
    refreshing: false,
  }),
}));

vi.mock('@/lib/task-meta-navigation', () => ({
  openContextsScreen: vi.fn(),
  openProjectScreen: vi.fn(),
}));

vi.mock('../lib/app-log', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
}));

vi.mock('./use-task-list-selection', () => ({
  useTaskListSelection: (params: unknown) => {
    taskListSelectionParamsSpy(params);
    return taskListSelectionState.current;
  },
  usePruneSelectionToVisible: () => undefined,
}));

vi.mock('./task-list/TaskListBulkBar', () => ({
  TaskListBulkBar: (props: any) => React.createElement('TaskListBulkBar', props),
  getBulkMoveStatusOptions: (currentStatus?: string) => (
    ['inbox', 'next', 'waiting', 'someday', 'done', 'reference'].filter((status) => status !== currentStatus)
  ),
}));

vi.mock('./task-list/TaskListBulkOrganizeModal', () => ({
  TaskListBulkOrganizeModal: (props: any) => {
    bulkOrganizeModalPropsSpy(props);
    return React.createElement('TaskListBulkOrganizeModal', props);
  },
}));

const resetTaskListSelectionState = () => {
  taskListSelectionState.current = {
    bulkActionLabel: 'Move',
    bulkActionLoading: false,
    exitSelectionMode: vi.fn(),
    handleBatchAddTag: vi.fn(),
    handleBatchDelete: vi.fn(),
    handleBatchOrganize: vi.fn(),
    handleBatchMove: vi.fn(),
    handleBatchRemoveTags: vi.fn(),
    hasSelection: false,
    multiSelectedIds: new Set(),
    rangeSelectMode: false,
    removableTagOptions: [],
    removeTagPickerVisible: false,
    selectedIdsArray: [],
    selectionMode: false,
    setRemoveTagPickerVisible: vi.fn(),
    setTagInput: vi.fn(),
    setTagModalVisible: vi.fn(),
    tagInput: '',
    tagModalVisible: false,
    toggleMultiSelect: vi.fn(),
    toggleRangeSelectMode: vi.fn(),
  };
};

vi.mock('./task-filter-sheet', () => ({
  TaskFilterSheet: (props: any) => {
    taskFilterSheetPropsSpy(props);
    return null;
  },
}));

vi.mock('./task-list/TaskListHeader', () => ({
  TaskListHeader: (props: any) => {
    taskListHeaderPropsSpy(props);
    return React.createElement('TaskListHeader', props);
  },
}));

vi.mock('./task-list/TaskListSortModal', () => ({
  TaskListSortModal: () => null,
}));

vi.mock('./task-list/TaskListTagModal', () => ({
  TaskListTagModal: () => null,
}));


// eslint-disable-next-line import/first
import { TaskList } from './task-list';

const latestHeaderProps = () => taskListHeaderPropsSpy.mock.calls.at(-1)?.[0];

describe('TaskList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTaskListSelectionState();
    storeState.tasks = [];
    storeState._allTasks = [];
    storeState.areas = [];
    storeState.projects = [projectFixture as Project];
    storeState._allProjects = [projectFixture as Project];
    storeState.sections = [];
    storeState._allSections = [];
    storeState.highlightTaskId = null;
    mobileAreaFilterState.current = {
      areaById: new Map(),
      resolvedAreaFilter: { included: [], excluded: [] },
    };
    storeState.settings = {
      ai: { enabled: false },
      appearance: {},
      features: {},
    };

    vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
      callback(0);
      return 1;
    });
  });

  it('labels the active search chip with Search rather than the input placeholder', async () => {
    storeState.tasks = [makeTask('done-1', 'Milk', { status: 'done' })];
    storeState._allTasks = storeState.tasks;
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<TaskList statusFilter="done" title="Done" />); });
    act(() => { taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0].selections.setSearchQuery(' MILK '); });
    expect(latestHeaderProps().activeFilterChips.find((chip: { id: string }) => chip.id === 'search').label)
      .toBe('Search: MILK');
    act(() => tree.unmount());
  });

  it('offers No estimate in an enabled list when no tasks have estimates', async () => {
    storeState.tasks = [makeTask('plain', 'Unestimated task')];
    storeState._allTasks = storeState.tasks;
    storeState.settings.features = { timeEstimates: true };
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<TaskList project={project} statusFilter="all" title="Launch" />); });
    await act(async () => { latestHeaderProps().onOpenFilters(); });

    const sheet = taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0];
    expect(sheet.visible).toBe(true);
    expect(sheet.options.visibility.timeEstimate).toBe(true);
    expect(sheet.options.timeEstimates).toContain('none');
    expect(sheet.selections.timeEstimates).toEqual([]);

    await act(async () => { sheet.selections.toggleTimeEstimate('none'); });
    expect(taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0].selections.criteria.timeEstimates).toEqual(['none']);
    expect(latestHeaderProps().activeFilterChips).toContainEqual(expect.objectContaining({ id: 'time:none', label: 'No estimate' }));
    act(() => tree.unmount());
  });

  it.each(['reference', 'done'] as const)('removes an included token from the %s header without excluding it', async (status) => {
    storeState.tasks = [makeTask('task-1', 'Milk', { status, tags: ['#milk'] })];
    storeState._allTasks = storeState.tasks;
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<TaskList statusFilter={status} title={status} />); });
    act(() => { taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0].selections.toggleToken('#milk'); });
    const chip = latestHeaderProps().activeFilterChips.find((entry: { id: string }) => entry.id === 'token:#milk');
    act(() => { chip.onPress(); });
    const selections = taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0].selections;
    expect(selections.tokens).toEqual([]);
    expect(selections.excludedTokens).toEqual([]);
    act(() => tree.unmount());
  });

  it('passes the Inbox edit tab as an Automatic default rather than explicit Edit intent', async () => {
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          defaultEditTab="task"
          showHeader={false}
          statusFilter="inbox"
          title="Inbox"
        />,
      );
    });

    const modalProps = taskEditModalPropsSpy.mock.calls.at(-1)?.[0];
    expect(modalProps).toEqual(expect.objectContaining({ automaticDefaultTab: 'task' }));
    expect(modalProps).not.toHaveProperty('defaultTab');
    act(() => tree.unmount());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('enables direct controls only for Inbox and leaves other task lists on overflow', async () => {
    let inboxTree!: ReturnType<typeof create>;
    await act(async () => {
      inboxTree = create(
        <TaskList
          groupBy="none"
          onChangeGroupBy={vi.fn()}
          showHeader={false}
          statusFilter="inbox"
          title="Inbox"
        />,
      );
    });
    expect(latestHeaderProps()).toEqual(expect.objectContaining({
      directControls: true,
      groupByLabel: expect.any(String),
      onOpenGroup: expect.any(Function),
    }));
    act(() => inboxTree.unmount());

    let waitingTree!: ReturnType<typeof create>;
    await act(async () => {
      waitingTree = create(
        <TaskList showHeader={false} statusFilter="waiting" title="Waiting" />,
      );
    });
    expect(latestHeaderProps().directControls).not.toBe(true);
    expect(latestHeaderProps().showOverflow).toBe(true);
    act(() => waitingTree.unmount());
  });

  it('mounts the neutral overflow in the navigation header without an empty inline toolbar row', async () => {
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          overflowPlacement="navigation"
          showHeader={false}
          statusFilter="reference"
          title="Reference"
        />,
      );
    });

    expect(latestHeaderProps().showOverflow).toBe(false);
    const headerOptions = navigationSetOptionsMock.mock.calls
      .map(([options]) => options)
      .find((options) => typeof options.headerRight === 'function');
    expect(headerOptions).toBeTruthy();
    expect(headerOptions.headerRight().props.renderOverflowOnly).toBe(true);

    act(() => tree.unmount());
  });

  it('keeps Inbox rows global while other status lists retain the selected area', async () => {
    const work: Area = {
      id: 'area-work', name: 'Work', color: '#2563eb', order: 0,
      createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
    };
    const personal: Area = { ...work, id: 'area-personal', name: 'Personal', order: 1 };
    const personalProject: Project = { ...project, id: 'project-personal', areaId: personal.id };
    const parkedProject: Project = { ...project, id: 'project-parked', status: 'someday' };
    storeState.areas = [work, personal];
    storeState.projects = [project, personalProject, parkedProject];
    storeState._allProjects = storeState.projects;
    mobileAreaFilterState.current = {
      areaById: new Map([[work.id, work], [personal.id, personal]]),
      resolvedAreaFilter: { included: [work.id], excluded: [personal.id, '__none__'] },
    };
    const inboxTasks = [
      makeTask('work-inbox', 'Work inbox', { status: 'inbox', projectId: undefined, areaId: work.id }),
      makeTask('personal-inbox', 'Personal inbox', { status: 'inbox', projectId: undefined, areaId: personal.id }),
      makeTask('inherited-inbox', 'Inherited inbox', { status: 'inbox', projectId: personalProject.id }),
      makeTask('unassigned-inbox', 'Unassigned inbox', { status: 'inbox', projectId: undefined, areaId: undefined }),
      makeTask('parked-inbox', 'Parked inbox', { status: 'inbox', projectId: parkedProject.id }),
    ];
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<TaskList showHeader={false} statusFilter="inbox" taskSource={inboxTasks} title="Inbox" />);
    });
    const inboxIds = (flatListPropsSpy.mock.calls.at(-1)?.[0].data as { type: string; task?: Task }[])
      .filter((item) => item.type === 'task')
      .map((item) => item.task!.id);
    expect(inboxIds).toEqual(['work-inbox', 'personal-inbox', 'inherited-inbox', 'unassigned-inbox']);
    act(() => tree.unmount());

    await act(async () => {
      tree = create(<TaskList showHeader={false} statusFilter="next" taskSource={[
        makeTask('work-next', 'Work next', { projectId: undefined, areaId: work.id }),
        makeTask('personal-next', 'Personal next', { projectId: undefined, areaId: personal.id }),
      ]} title="Next" />);
    });
    const nextIds = (flatListPropsSpy.mock.calls.at(-1)?.[0].data as { type: string; task?: Task }[])
      .filter((item) => item.type === 'task')
      .map((item) => item.task!.id);
    expect(nextIds).toEqual(['work-next']);
    act(() => tree.unmount());
  });

  it.each([
    ['default', ['ref-1', 'ref-2']],
    ['title', ['ref-2', 'ref-1']],
  ] as const)('shows project and tag-matched references in %s order (#1401)', async (sortBy, expectedIds) => {
    const active = makeTask('task-1', 'Write intro');
    const ownReference = makeTask('ref-1', 'Style guide', { status: 'reference' });
    const tagReference = makeTask('ref-2', 'Shared bibliography', { status: 'reference', projectId: 'project-2', tags: ['#research'] });
    const unrelatedReference = makeTask('ref-3', 'Elsewhere', { status: 'reference', projectId: 'project-2' });
    storeState.tasks = [active, ownReference, tagReference, unrelatedReference];
    storeState.projects = [{ ...projectFixture, tagIds: ['#research'] } as Project];

    let tree!: ReturnType<typeof create>;
    try {
      await act(async () => {
        tree = create(
          <TaskList
            project={{ id: project.id, sortBy }}
            showHeader={false}
            statusFilter="all"
            taskSource={[active, ownReference]}
            title={project.title}
          />,
        );
      });

      const data = flatListPropsSpy.mock.calls.at(-1)?.[0].data as { type: string; id?: string; count?: number; task?: Task }[];
      const sectionIndex = data.findIndex((item) => item.type === 'section' && item.id === 'project-reference-tasks');
      expect(sectionIndex).toBeGreaterThan(-1);
      expect(data[sectionIndex].count).toBe(2);
      const referenceIds = data.filter((item) => item.type === 'task' && item.task?.status === 'reference').map((item) => item.task!.id);
      expect(referenceIds).toEqual(expectedIds);

      expect(data.findIndex((item) => item.type === 'task' && item.task?.id === 'task-1')).toBeLessThan(sectionIndex);

      act(() => {
        tree.unmount();
      });
    } finally {
      storeState.projects = [projectFixture as Project];
    }
  });

  it('includes archived-project references on demand and drops stale archived project selections', async () => {
    taskListSelectionState.current = {
      ...taskListSelectionState.current,
      selectionMode: true,
    };
    const archivedProject: Project = {
      ...project,
      id: 'project-archived',
      title: 'Finished launch',
      status: 'archived',
      order: 1,
    };
    const deletedProject: Project = {
      ...project,
      id: 'project-deleted',
      title: 'Deleted launch',
      deletedAt: '2026-09-10T00:00:00.000Z',
      order: 2,
    };
    const activeReference = makeTask('ref-active', 'Current notes', { status: 'reference' });
    const archivedReference = makeTask('ref-archived', 'Historical notes', {
      status: 'reference',
      projectId: archivedProject.id,
    });
    const deletedProjectReference = makeTask('ref-deleted-project', 'Deleted project notes', {
      status: 'reference',
      projectId: deletedProject.id,
    });
    const deletedReference = makeTask('ref-deleted', 'Deleted note', {
      status: 'reference',
      deletedAt: '2026-09-10T00:00:00.000Z',
    });
    storeState.tasks = [activeReference, archivedReference, deletedProjectReference, deletedReference];
    storeState._allTasks = storeState.tasks;
    storeState.projects = [project, archivedProject];
    storeState._allProjects = [project, archivedProject, deletedProject];

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          enableBulkActions
          showHeader={false}
          statusFilter="reference"
          title="Reference"
        />,
      );
    });

    const visibleTaskIds = () => (flatListPropsSpy.mock.calls.at(-1)?.[0].data as { type: string; task?: Task }[])
      .filter((item) => item.type === 'task')
      .map((item) => item.task!.id);
    const latestFilterSheetProps = () => taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0];
    const archiveSwitch = () => React.Children.toArray(latestFilterSheetProps().topContent.props.children)
      .find((child) => React.isValidElement(child) && typeof (child.props as any).onValueChange === 'function') as React.ReactElement<any>;

    expect(visibleTaskIds()).toEqual(['ref-active']);
    expect(latestFilterSheetProps().options.projects).toEqual([
      { id: project.id, title: project.title },
    ]);

    await act(async () => {
      archiveSwitch().props.onValueChange(true);
    });
    expect(visibleTaskIds()).toEqual(['ref-active', 'ref-archived']);
    expect(latestFilterSheetProps().options.projects).toEqual([
      { id: project.id, title: project.title },
      { id: archivedProject.id, title: archivedProject.title },
    ]);
    expect(latestFilterSheetProps().hasAdditionalActiveFilters).toBe(true);

    const referenceRows = tree.root.findAllByType('SwipeableTaskItem' as unknown as React.ElementType);
    const activeRow = referenceRows.find((row) => row.props.task.id === activeReference.id)!;
    const archivedRow = referenceRows.find((row) => row.props.task.id === archivedReference.id)!;
    expect(activeRow.props.interactionDisabled).toBe(false);
    expect(activeRow.props.selectionMode).toBe(true);
    expect(archivedRow.props.interactionDisabled).toBe(true);
    expect(archivedRow.props.allowInspectionWhenDisabled).toBe(true);
    expect(archivedRow.props.selectionMode).toBe(false);
    const canSelectTaskId = taskListSelectionParamsSpy.mock.calls.at(-1)?.[0].canSelectTaskId;
    expect(canSelectTaskId(activeReference.id)).toBe(true);
    expect(canSelectTaskId(archivedReference.id)).toBe(false);

    act(() => {
      archivedRow.props.actions.changeStatus(archivedReference, 'next');
      archivedRow.props.actions.remove(archivedReference);
      archivedRow.props.actions.toggleSelect(archivedReference);
      archivedRow.props.actions.edit(archivedReference);
    });
    expect(updateTaskMock).not.toHaveBeenCalled();
    expect(storeState.deleteTask).not.toHaveBeenCalled();
    expect(taskListSelectionState.current.toggleMultiSelect).not.toHaveBeenCalled();
    const editor = taskEditModalPropsSpy.mock.calls.at(-1)?.[0];
    expect(editor).toEqual(expect.objectContaining({
      visible: true,
      readOnly: true,
      task: archivedReference,
    }));
    act(() => {
      editor.onSave(archivedReference.id, { title: 'Should not write' });
    });
    expect(updateTaskMock).not.toHaveBeenCalled();

    act(() => {
      activeRow.props.actions.toggleSelect(activeReference);
    });
    expect(taskListSelectionState.current.toggleMultiSelect).toHaveBeenCalledWith(
      activeReference.id,
      { visibleTaskIds: [activeReference.id] },
    );

    await act(async () => {
      latestFilterSheetProps().selections.toggleProject(archivedProject.id);
    });
    expect(visibleTaskIds()).toEqual(['ref-archived']);

    await act(async () => {
      archiveSwitch().props.onValueChange(false);
    });
    expect(latestFilterSheetProps().selections.projects).toEqual([]);
    expect(visibleTaskIds()).toEqual(['ref-active']);
    expect(latestFilterSheetProps().options.projects).toEqual([
      { id: project.id, title: project.title },
    ]);

    act(() => tree.unmount());
  });

  it('uses all-term substring search only in the Reference list', async () => {
    const referenceMatch = makeTask('ref-match', 'Keystone 1', {
      status: 'reference',
      projectId: undefined,
      description: 'Appendix 2',
    });
    const referenceMiss = makeTask('ref-miss', 'Keystone 1', {
      status: 'reference',
      projectId: undefined,
      description: 'Appendix',
    });
    storeState.tasks = [referenceMatch, referenceMiss];
    storeState._allTasks = storeState.tasks;

    let referenceTree!: ReturnType<typeof create>;
    await act(async () => {
      referenceTree = create(
        <TaskList showHeader={false} statusFilter="reference" title="Reference" />,
      );
    });
    await act(async () => {
      taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0].selections.setSearchQuery('ke 1 2');
    });
    const referenceIds = (flatListPropsSpy.mock.calls.at(-1)?.[0].data as { type: string; task?: Task }[])
      .filter((item) => item.type === 'task')
      .map((item) => item.task!.id);
    expect(referenceIds).toEqual(['ref-match']);
    act(() => referenceTree.unmount());

    const inboxTask = makeTask('inbox-match-by-terms-only', 'Keystone 1', {
      status: 'inbox',
      projectId: undefined,
      description: 'Appendix 2',
    });
    storeState.tasks = [inboxTask];
    storeState._allTasks = storeState.tasks;
    let inboxTree!: ReturnType<typeof create>;
    await act(async () => {
      inboxTree = create(
        <TaskList showHeader={false} statusFilter="inbox" title="Inbox" />,
      );
    });
    await act(async () => {
      taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0].selections.setSearchQuery('ke 1 2');
    });
    const inboxIds = (flatListPropsSpy.mock.calls.at(-1)?.[0].data as { type: string; task?: Task }[])
      .filter((item) => item.type === 'task')
      .map((item) => item.task!.id);
    expect(inboxIds).toEqual([]);
    act(() => inboxTree.unmount());
  });

  it('normalizes legacy bare Reference tags into active filters that constrain the list', async () => {
    const adminReference = makeTask('ref-admin', 'Admin handbook', {
      status: 'reference',
      projectId: undefined,
      tags: ['admin'],
    });
    const homeReference = makeTask('ref-home', 'Home handbook', {
      status: 'reference',
      projectId: undefined,
      tags: ['#home'],
    });
    storeState.tasks = [adminReference, homeReference];
    storeState._allTasks = storeState.tasks;

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList showHeader={false} statusFilter="reference" title="Reference" />,
      );
    });
    await act(async () => {
      latestHeaderProps().onOpenFilters();
    });

    const sheet = taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0];
    expect(sheet.options.tokens).toEqual(['#admin', '#home']);

    await act(async () => {
      sheet.selections.toggleToken('#admin');
    });

    const visibleReferenceIds = (flatListPropsSpy.mock.calls.at(-1)?.[0].data as { type: string; task?: Task }[])
      .filter((item) => item.type === 'task')
      .map((item) => item.task!.id);
    expect(visibleReferenceIds).toEqual(['ref-admin']);
    expect(latestHeaderProps()).toEqual(expect.objectContaining({
      filterActiveCount: 1,
      hasActiveFilters: true,
    }));

    act(() => tree.unmount());
  });

  it('shows only project-archive-owned sections in read-only project history', async () => {
    const archivedAt = '2026-09-07T17:55:52.636Z';
    const manuallyDeletedAt = '2026-09-01T10:00:00.000Z';
    const archivedSection = {
      id: 'section-archived',
      projectId: project.id,
      title: 'Preserved history',
      order: 0,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: archivedAt,
      deletedAt: archivedAt,
      projectArchivedAt: archivedAt,
    };
    const manuallyDeletedSection = {
      id: 'section-manual',
      projectId: project.id,
      title: 'Deleted earlier',
      order: 1,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: archivedAt,
      deletedAt: archivedAt,
      projectArchivedAt: archivedAt,
      deletedAtBeforeProjectArchive: manuallyDeletedAt,
    };
    const linkedTask = makeTask('task-linked', 'Cancelled in section', {
      status: 'archived',
      sectionId: archivedSection.id,
      cancelledAt: archivedAt,
      projectArchivedAt: archivedAt,
    });
    const formerlyLinkedTask = makeTask('task-unsectioned', 'Previously deleted section', {
      status: 'archived',
      sectionId: manuallyDeletedSection.id,
      cancelledAt: archivedAt,
      projectArchivedAt: archivedAt,
    });
    storeState._allSections = [archivedSection, manuallyDeletedSection] as any;

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          project={{ id: project.id, includeArchived: true, readOnly: true, onAddTaskToSection: vi.fn() }}
          showHeader={false}
          statusFilter="all"
          taskSource={[linkedTask, formerlyLinkedTask]}
          title={project.title}
        />,
      );
    });

    const data = flatListPropsSpy.mock.calls.at(-1)?.[0].data as { type: string; id?: string; task?: Task }[];
    expect(data.find((item) => item.type === 'section' && item.id === archivedSection.id)).toBeTruthy();
    expect(data.find((item) => item.type === 'section' && item.id === manuallyDeletedSection.id)).toBeUndefined();
    expect(data.find((item) => item.type === 'task' && item.task?.id === linkedTask.id)).toBeTruthy();
    expect(data.find((item) => item.type === 'section' && item.id === 'no-section')).toBeTruthy();
    expect(tree.root.findAllByProps({ testID: `project-section-add-task-${archivedSection.id}` })).toHaveLength(0);

    act(() => {
      tree.unmount();
    });
  });

  it('collapses project tasks while keeping the section add buttons and reorder targets available', async () => {
    const at = '2026-06-01T00:00:00.000Z';
    const populated = { id: 'populated', projectId: project.id, title: 'Planning', order: 0, createdAt: at, updatedAt: at };
    const empty = { ...populated, id: 'empty', title: 'Research', order: 1 };
    storeState.sections = [populated, empty];
    storeState._allSections = storeState.sections;
    const task = makeTask('task-plan', 'Write the plan', { sectionId: populated.id });
    const onAddTaskToSection = vi.fn();
    const render = (reorderMode: boolean) => (
      <TaskList
        project={{ id: project.id, enableReorder: true, onAddTaskToSection, reorderMode }}
        statusFilter="all"
        taskSource={[task]}
        title={project.title}
      />
    );
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(render(false)); });
    const button = (testID: string) => tree.root.findAllByProps({ testID })[0];
    const toggle = () => button('project-section-toggle-populated');
    const listData = () => flatListPropsSpy.mock.calls.at(-1)?.[0].data;

    expect(toggle().props.accessibilityState.expanded).toBe(true);
    expect(listData()).toContainEqual(expect.objectContaining({ type: 'task', task }));
    await act(async () => { toggle().props.onPress(); });
    expect(toggle().props.accessibilityState.expanded).toBe(false);
    expect(listData()).not.toContainEqual(expect.objectContaining({ type: 'task', task }));
    const emptyAdd = button('project-section-add-task-empty');
    expect(emptyAdd.props.accessibilityLabel).toBe('Add task to Research');
    await act(async () => {
      emptyAdd.props.onPress();
      button('project-section-add-task-populated').props.onPress();
    });
    expect(onAddTaskToSection.mock.calls).toEqual([['empty'], ['populated']]);
    expect(toggle().props.accessibilityState.expanded).toBe(false);

    await act(async () => { tree.update(render(true)); });
    const dragList = tree.root.find((node) => String(node.type) === 'DraggableFlatList');
    expect(dragList.props.data.map((item: { key: string }) => item.key))
      .toEqual(['section:populated', 'task:task-plan', 'section:empty']);
    expect(button('project-section-add-task-empty')).toBeUndefined();

    await act(async () => { tree.update(render(false)); });
    expect(toggle().props.accessibilityState.expanded).toBe(false);
    await act(async () => { toggle().props.onPress(); });
    expect(listData()).toContainEqual(expect.objectContaining({ type: 'task', task }));

    await act(async () => { taskFilterSheetPropsSpy.mock.calls.at(-1)?.[0].selections.setSearchQuery('no matching tasks'); });
    expect(listData()).toHaveLength(0);
    expect(button('project-section-add-task-empty')).toBeUndefined();
    act(() => tree.unmount());
  });

  it('labels each section with its flow only in a Per section project (#1429)', async () => {
    const at = '2026-06-01T00:00:00.000Z';
    const book = { id: 'book', projectId: project.id, title: 'Book campsite', order: 0, isSequential: true, createdAt: at, updatedAt: at };
    const prep = { id: 'prep', projectId: project.id, title: 'Prep', order: 1, createdAt: at, updatedAt: at };
    storeState.sections = [book, prep] as any;
    storeState._allSections = [book, prep] as any;
    const tasks = [makeTask('find-site', 'Find campsite', { sectionId: 'book' }), makeTask('find-tent', 'Find tent', { sectionId: 'prep' })];
    const labels = async (projectRow: Project) => {
      storeState.projects = [projectRow];
      storeState._allProjects = [projectRow];
      let tree!: ReturnType<typeof create>;
      await act(async () => {
        tree = create(
          <TaskList project={{ id: project.id }} showHeader={false} statusFilter="all" taskSource={tasks} title={project.title} />,
        );
      });
      const found = ['book', 'prep'].map((id) => tree.root.findAllByProps({ testID: `project-section-flow-label-${id}` })[0]?.props.children);
      act(() => { tree.unmount(); });
      return found;
    };

    expect(await labels({ ...project, perSectionFlow: true })).toEqual(['Sequential', 'Parallel']);
    expect(await labels({ ...project, isSequential: true, perSectionFlow: true })).toEqual([undefined, undefined]);
    expect(await labels(project)).toEqual([undefined, undefined]);
  });

  it('passes a group control to non-reference list headers', async () => {
    const onChangeGroupBy = vi.fn();
    let tree!: ReturnType<typeof create>;

    await act(async () => {
      tree = create(
        <TaskList
          groupBy="tag"
          onChangeGroupBy={onChangeGroupBy}
          showHeader={false}
          statusFilter="inbox"
          taskSource={[]}
          title="Inbox"
        />,
      );
    });

    expect(latestHeaderProps()).toEqual(expect.objectContaining({
      groupByLabel: 'Tags',
      onOpenGroup: expect.any(Function),
    }));

    act(() => {
      tree.unmount();
    });
  });

  it('does not leak a Someday task from a Someday project into the Someday task list', async () => {
    const workArea: Area = {
      id: 'area-work',
      name: 'Work',
      color: '#3b82f6',
      order: 0,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    };
    const somedayProject: Project = {
      ...project,
      id: 'project-someday',
      title: 'Someday ideas',
      status: 'someday',
      areaId: workArea.id,
    };
    const somedayTask = makeTask('someday-project-task', 'Try a pottery class', {
      status: 'someday',
      projectId: somedayProject.id,
    });
    storeState.areas = [workArea];
    storeState.projects = [somedayProject];
    mobileAreaFilterState.current = {
      areaById: new Map([[workArea.id, workArea]]),
      resolvedAreaFilter: { included: [workArea.id], excluded: [] },
    };

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          groupBy="project"
          onChangeGroupBy={vi.fn()}
          showHeader={false}
          statusFilter="someday"
          taskSource={[somedayTask]}
          title="Someday"
        />,
      );
    });

    const data = flatListPropsSpy.mock.calls.at(-1)?.[0].data as { type: string; title?: string; task?: Task }[];
    expect(data.some((item) => item.type === 'task' && item.task?.id === somedayTask.id)).toBe(false);

    act(() => {
      tree.unmount();
    });
  });

  it('folds a grouping heading, dropping its rows from the list data', async () => {
    const tagged = makeTask('task-tagged', 'Book the venue', { status: 'inbox', projectId: undefined, tags: ['events'] });
    const untagged = makeTask('task-untagged', 'Fix the printer', { status: 'inbox', projectId: undefined });
    let tree!: ReturnType<typeof create>;

    await act(async () => {
      tree = create(
        <TaskList
          groupBy="tag"
          onChangeGroupBy={vi.fn()}
          showHeader={false}
          statusFilter="inbox"
          taskSource={[tagged, untagged]}
          title="Inbox"
        />,
      );
    });

    const listData = () => flatListPropsSpy.mock.calls.at(-1)?.[0].data as any[];
    const header = listData().find((item) => item.type === 'section' && item.id === 'tag:events');
    expect(header).toMatchObject({ title: 'events', count: 1, collapsible: true, collapsed: false });
    expect(listData().some((item) => item.type === 'task' && item.task.id === 'task-tagged')).toBe(true);

    const renderItem = flatListPropsSpy.mock.calls.at(-1)?.[0].renderItem;
    await act(async () => {
      renderItem({ item: header }).props.onPress();
    });

    expect(listData().find((item) => item.type === 'section' && item.id === 'tag:events'))
      .toMatchObject({ count: 1, collapsed: true });

    expect(listData().some((item) => item.type === 'task' && item.task.id === 'task-tagged')).toBe(false);
    expect(listData().some((item) => item.type === 'task' && item.task.id === 'task-untagged')).toBe(true);

    act(() => {
      tree.unmount();
    });
  });

  it('publishes project selection actions to an external bulk bar with organize available', async () => {
    taskListSelectionState.current = {
      ...taskListSelectionState.current,
      hasSelection: true,
      selectedIdsArray: ['task-1', 'task-2'],
      selectionMode: true,
    };
    const onBulkBarPropsChange = vi.fn();
    let tree!: ReturnType<typeof create>;

    await act(async () => {
      tree = create(
        <TaskList
          bulkBarPlacement="external"
          onBulkBarPropsChange={onBulkBarPropsChange}
          project={{ id: project.id, enableBulkOrganize: true }}
          showHeader={false}
          statusFilter="all"
          taskSource={[]}
          title={project.title}
        />,
      );
    });

    const bulkBarProps = onBulkBarPropsChange.mock.calls.at(-1)?.[0];
    expect(bulkBarProps).toEqual(expect.objectContaining({
      hasSelection: true,
      selectedCount: 2,
    }));
    expect(typeof bulkBarProps.onOpenOrganize).toBe('function');
    expect(tree.root.findAll((node) => String(node.type) === 'TaskListBulkBar')).toHaveLength(0);

    act(() => {
      bulkBarProps.onOpenOrganize();
    });

    expect(bulkOrganizeModalPropsSpy.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({
      selectedCount: 2,
      visible: true,
    }));
  });

  it('omits the Reorder shortcut when a project has no visible reorder targets', async () => {
    taskListSelectionState.current = {
      ...taskListSelectionState.current,
      selectionMode: true,
    };
    const onBulkBarPropsChange = vi.fn();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          bulkBarPlacement="external"
          onBulkBarPropsChange={onBulkBarPropsChange}
          project={{ id: project.id, enableReorder: true }}
          showHeader={false}
          statusFilter="all"
          taskSource={[]}
          title={project.title}
        />,
      );
    });
    expect(onBulkBarPropsChange.mock.calls.at(-1)?.[0].onReorder).toBeUndefined();
    act(() => tree.unmount());
  });

  it('keeps read-only project rows inspectable while removing every mutation surface', async () => {
    const archivedTask = makeTask('archived-task', 'Historical task', { status: 'archived' });
    taskListSelectionState.current = {
      ...taskListSelectionState.current,
      hasSelection: true,
      selectedIdsArray: [archivedTask.id],
      selectionMode: true,
    };
    const onBulkBarPropsChange = vi.fn();
    let tree!: ReturnType<typeof create>;

    await act(async () => {
      tree = create(
        <TaskList
          enableBulkActions
          bulkBarPlacement="external"
          onBulkBarPropsChange={onBulkBarPropsChange}
          project={{
            id: project.id,
            enableReorder: true,
            includeArchived: true,
            readOnly: true,
            reorderMode: true,
          }}
          showHeader={false}
          statusFilter="all"
          taskSource={[archivedTask]}
          title={project.title}
        />,
      );
    });

    const row = tree.root.findByType('SwipeableTaskItem' as unknown as React.ElementType);
    expect(row.props.interactionDisabled).toBe(true);
    expect(row.props.allowInspectionWhenDisabled).toBe(true);
    expect(row.props.selectionMode).toBe(false);
    expect(row.props.actions.toggleSelect).toBeUndefined();
    expect(tree.root.findAll((node) => String(node.type) === 'DraggableFlatList')).toHaveLength(0);
    expect(onBulkBarPropsChange.mock.calls.at(-1)?.[0]).toBeNull();

    act(() => {
      row.props.actions.edit(archivedTask);
      row.props.actions.changeStatus(archivedTask, 'done');
      row.props.actions.remove(archivedTask);
    });
    expect(updateTaskMock).not.toHaveBeenCalled();
    expect(storeState.deleteTask).not.toHaveBeenCalled();
    const editor = taskEditModalPropsSpy.mock.calls.at(-1)?.[0];
    expect(editor).toEqual(expect.objectContaining({
      visible: true,
      readOnly: true,
      task: archivedTask,
    }));
    act(() => {
      editor.onSave(archivedTask.id, { title: 'Should not write' });
    });
    expect(updateTaskMock).not.toHaveBeenCalled();

    act(() => tree.unmount());
  });


  it('omits the current page status from bulk move options and orders Done before Reference', async () => {
    taskListSelectionState.current = {
      ...taskListSelectionState.current,
      hasSelection: true,
      selectedIdsArray: ['task-1'],
      selectionMode: true,
    };
    let tree!: ReturnType<typeof create>;

    await act(async () => {
      tree = create(
        <TaskList
          showHeader={false}
          statusFilter="inbox"
          taskSource={[]}
          title="Inbox"
        />,
      );
    });

    const bulkBarProps = tree.root.findAll((node) => String(node.type) === 'TaskListBulkBar')[0]?.props;
    expect(bulkBarProps.statusOptions).toEqual(['next', 'waiting', 'someday', 'done', 'reference']);

    act(() => {
      tree.unmount();
    });
  });

  it('scrolls to a row flagged via the shared highlightTaskId, e.g. quick-capture (#916)', async () => {
    const captured = makeTask('capture-task', 'Captured into project', { status: 'inbox' });
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          project={{ id: project.id }}
          showHeader={false}
          statusFilter="all"
          taskSource={[captured]}
          title={project.title}
        />,
      );
    });


    storeState.highlightTaskId = 'capture-task';
    await act(async () => {
      tree.update(
        <TaskList
          project={{ id: project.id }}
          showHeader={false}
          statusFilter="all"
          taskSource={[captured]}
          title={project.title}
        />,
      );
    });

    expect(flatListScrollToIndexMock).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }));


    const flatListProps = flatListPropsSpy.mock.calls.at(-1)?.[0];
    act(() => {
      flatListProps.onScrollToIndexFailed({ index: 4, averageItemLength: 90 });
    });
    expect(flatListScrollToOffsetMock).toHaveBeenCalledWith({ offset: 360, animated: false });

    act(() => {
      tree.unmount();
    });
  });

  it('does not scroll a highlighted row while project reorder mode is active (#916)', async () => {
    const existing = makeTask('task-1', 'Existing task', { status: 'inbox' });
    storeState.highlightTaskId = existing.id;
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          project={{ id: project.id, enableReorder: true, reorderMode: true }}
          showHeader={false}
          statusFilter="all"
          taskSource={[existing]}
          title={project.title}
        />,
      );
    });


    expect(flatListScrollToIndexMock).not.toHaveBeenCalled();
    expect(tree.root.findAll((node) => String(node.type) === 'DraggableFlatList').length).toBeGreaterThan(0);

    act(() => {
      tree.unmount();
    });
  });


  it('hands the store result back to the editor so a failed save can surface', async () => {
    const visibleTask = makeTask('task-save', 'Review launch notes');
    updateTaskMock.mockResolvedValue({ success: false, error: 'Task is deleted' });

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          showHeader={false}
          statusFilter="next"
          taskSource={[visibleTask]}
          title="Next"
        />,
      );
    });

    const onSave = taskEditModalPropsSpy.mock.calls.at(-1)?.[0].onSave;
    let saveResult: unknown;
    await act(async () => {
      saveResult = await onSave('task-save', { title: 'Review launch notes v2' });
    });

    expect(updateTaskMock).toHaveBeenCalledWith('task-save', { title: 'Review launch notes v2' });
    expect(saveResult).toEqual({ success: false, error: 'Task is deleted' });

    act(() => {
      tree.unmount();
    });
  });

  it('passes shared row context to task rows instead of making each row subscribe to the store', async () => {
    const visibleTask = makeTask('task-row-context', 'Review launch notes');
    storeState.tasks = [visibleTask];
    storeState._allTasks = [visibleTask];

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          showHeader={false}
          statusFilter="next"
          taskSource={[visibleTask]}
          title="Next"
        />,
      );
    });

    const row = tree.root.findByType('SwipeableTaskItem' as unknown as React.ElementType);
    expect(row.props.rowContext).toEqual(expect.objectContaining({
      areas: storeState.areas,
      focusedCount: 0,
      projects: storeState.projects,
      restoreTask: storeState.restoreTask,
      updateTask: updateTaskMock,
    }));
    expect(row.props.rowContext).toEqual(expect.objectContaining({
      focusTaskLimit: 3,
      showTaskAge: false,
      showStatusBadge: true,
      timeEstimatesEnabled: true,
    }));

    act(() => {
      tree.unmount();
    });
  });

  it('refreshes shared row status visibility when the editor layout changes (#1405)', async () => {
    const task = makeTask('status-layout', 'Task');
    const renderList = () => <TaskList showHeader={false} statusFilter="next" taskSource={[task]} title="Next" />;
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(renderList()); });
    const showStatusBadge = () => tree.root.findByType('SwipeableTaskItem' as unknown as React.ElementType).props.rowContext.showStatusBadge;
    expect(showStatusBadge()).toBe(true);
    storeState.settings = { ...storeState.settings, gtd: { taskEditor: { hidden: ['status'] } } };
    await act(async () => { tree.update(renderList()); });
    expect(showStatusBadge()).toBe(false);
    storeState.settings = { ...storeState.settings, gtd: { taskEditor: { hidden: [] } } };
    await act(async () => { tree.update(renderList()); });
    expect(showStatusBadge()).toBe(true);
    act(() => { tree.unmount(); });
  });

  it('reads focusedCount from the memoized store selector, not a fresh scan of the rendered task list (#766)', async () => {
    const visibleTask = makeTask('task-row-context-derived', 'Review launch notes');


    storeState.tasks = Array.from(
      { length: 5 },
      (_, index) => makeTask(`misleading-focused-${index}`, `Misleading ${index}`, { isFocusedToday: true }),
    );
    storeState._allTasks = [visibleTask];

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <TaskList
          showHeader={false}
          statusFilter="next"
          taskSource={[visibleTask]}
          title="Next"
        />,
      );
    });

    const row = tree.root.findByType('SwipeableTaskItem' as unknown as React.ElementType);
    expect(row.props.rowContext.focusedCount).toBe(0);
    expect(storeState.getFocusedCount).toHaveBeenCalled();

    act(() => {
      tree.unmount();
    });
  });


  it('leaves untouched rows their existing props after one task changes (#766)', async () => {
    const listProps = (taskSource: Task[]) => ({
      showHeader: false,
      statusFilter: 'next' as const,
      taskSource,
      title: 'Next',
    });
    const tasks = Array.from({ length: 30 }, (_, index) => makeTask(`row-${index}`, `Task ${index}`));
    storeState.tasks = tasks;
    storeState._allTasks = tasks;

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<TaskList {...listProps(tasks)} />);
    });
    expect(new Set(rowRenderSpy.mock.calls.map(([id]) => id)).size).toBe(30);

    const rowPropsById = () => new Map(
      tree.root.findAllByType('SwipeableTaskItem' as never)
        .map((node) => [node.props.task.id as string, node.props]),
    );
    const before = rowPropsById();


    const editedTasks = tasks.map((task, index) => (
      index === 7 ? { ...task, title: 'Task 7 (edited)' } : task
    ));
    storeState.tasks = editedTasks;
    storeState._allTasks = editedTasks;

    await act(async () => {
      tree.update(<TaskList {...listProps(editedTasks)} />);
    });

    const after = rowPropsById();
    expect(after.get('row-7')?.task.title).toBe('Task 7 (edited)');
    const changed = [...after.entries()].filter(([id, props]) => (
      props.task !== before.get(id)?.task
      || props.actions !== before.get(id)?.actions
      || props.tc !== before.get(id)?.tc
      || props.rowContext !== before.get(id)?.rowContext
    ));
    expect(changed.map(([id]) => id)).toEqual(['row-7']);

    act(() => {
      tree.unmount();
    });
  });

  it('uses compact draggable rows without extra placeholder or scale overlays for long project reorder lists', async () => {
    const longTaskList = Array.from({ length: 130 }, (_, index) => makeTask(
      `task-${index}`,
      `Task ${index}`,
      { order: index },
    ));
    let tree!: ReturnType<typeof create>;

    await act(async () => {
      tree = create(
        <TaskList
          project={{ id: project.id, enableReorder: true, reorderMode: true }}
          showHeader={false}
          statusFilter="all"
          taskSource={longTaskList}
          title={project.title}
        />,
      );
    });

    const draggableList = tree.root.findByType('DraggableFlatList' as unknown as React.ElementType);
    expect(draggableList.props.data).toHaveLength(longTaskList.length);
    expect(draggableList.props.renderPlaceholder).toBeUndefined();
    expect(draggableList.props.animationConfig).toEqual(expect.objectContaining({
      overshootClamping: true,
    }));

    let row!: ReturnType<typeof create>;
    await act(async () => {
      row = create(
        draggableList.props.renderItem({
          drag: vi.fn(),
          getIndex: () => 80,
          isActive: false,
          item: { type: 'task', key: longTaskList[80].id, task: longTaskList[80] },
        }),
      );
    });

    expect(row.root.findAllByType('SwipeableTaskItem' as unknown as React.ElementType)).toHaveLength(0);
    expect(row.root.findAllByType('ScaleDecorator' as unknown as React.ElementType)).toHaveLength(0);
    expect(row.root.findByProps({ testID: 'project-task-reorder-row-task-80' })).toBeTruthy();
    expect(row.root.findByProps({ testID: 'project-task-drag-handle-task-80' })).toBeTruthy();

    act(() => {
      row.unmount();
      tree.unmount();
    });
  });


  it('leaves shown cancelled tasks out of project reorder, like done tasks (#1691)', async () => {
    const tasks = [
      makeTask('open', 'Open task', { order: 0 }),
      makeTask('done', 'Done task', { status: 'done', order: 1 }),
      makeTask('cancelled', 'Cancelled task', { status: 'archived', cancelledAt: '2026-09-02T10:00:00.000Z', order: 2 }),
    ];
    const render = (reorderMode: boolean) => (
      <TaskList
        project={{ id: project.id, enableReorder: true, reorderMode, includeArchived: true, includeDone: true, groupCompletedTasksLast: true }}
        showHeader={false}
        statusFilter="all"
        taskSource={tasks}
        title={project.title}
      />
    );
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(render(false)); });
    const completedToggle = tree.root.find((node) => String(node.type) === 'TouchableOpacity'
      && node.props.accessibilityState?.expanded === false && !node.props.testID);
    await act(async () => { completedToggle.props.onPress(); });
    const listData = flatListPropsSpy.mock.calls.at(-1)?.[0].data as Array<{ type: string; task?: { id: string } }>;
    expect(listData.flatMap((item) => item.type === 'task' ? [item.task!.id] : [])).toEqual(['open', 'cancelled', 'done']);

    await act(async () => { tree.update(render(true)); });
    const draggableList = tree.root.findByType('DraggableFlatList' as unknown as React.ElementType);
    expect(draggableList.props.data.map((item: { key: string }) => item.key)).toEqual(['task:open']);

    act(() => {
      tree.unmount();
    });
  });

  it('returns the normal list to the reorder viewport region on exit', async () => {
    const longTaskList = Array.from({ length: 30 }, (_, index) => makeTask(
      `task-${index}`,
      `Task ${index}`,
      { order: index },
    ));
    const propsFor = (reorderMode: boolean) => (
      <TaskList
        project={{ id: project.id, enableReorder: true, reorderMode }}
        showHeader={false}
        statusFilter="all"
        taskSource={longTaskList}
        title={project.title}
      />
    );
    let tree!: ReturnType<typeof create>;

    await act(async () => {
      tree = create(propsFor(true));
    });

    const draggableList = tree.root.findByType('DraggableFlatList' as unknown as React.ElementType);
    act(() => {
      draggableList.props.onScrollOffsetChange(800);
    });

    flatListScrollToIndexMock.mockClear();
    await act(async () => {
      tree.update(propsFor(false));
    });

    const call = flatListScrollToIndexMock.mock.calls.at(-1)?.[0];
    expect(call).toBeTruthy();
    expect(call.viewPosition).toBe(0);

    const data = flatListPropsSpy.mock.calls.at(-1)?.[0].data;
    expect(data[call.index]).toEqual(expect.objectContaining({ type: 'task' }));
    expect(data[call.index].task.id).toBe('task-10');

    act(() => {
      tree.unmount();
    });
  });

  it('uses the dropped order as the exit anchor before the store rerenders', async () => {
    const longTaskList = Array.from({ length: 30 }, (_, index) => makeTask(
      `task-${index}`,
      `Task ${index}`,
      { order: index },
    ));
    const propsFor = (reorderMode: boolean) => (
      <TaskList
        project={{ id: project.id, enableReorder: true, reorderMode }}
        showHeader={false}
        statusFilter="all"
        taskSource={longTaskList}
        title={project.title}
      />
    );
    let tree!: ReturnType<typeof create>;

    await act(async () => {
      tree = create(propsFor(true));
    });

    const draggableList = tree.root.findByType('DraggableFlatList' as unknown as React.ElementType);
    const droppedData = [...draggableList.props.data];
    const [moved] = droppedData.splice(0, 1);
    droppedData.splice(20, 0, moved);
    await act(async () => {
      draggableList.props.onDragEnd({ data: droppedData, from: 0, to: 20 });
      draggableList.props.onScrollOffsetChange(800);
    });
    expect(storeState.reorderProjectTasks).toHaveBeenCalledWith(project.id,
      expect.arrayContaining(['task-0']), null, 'task-0');

    flatListScrollToIndexMock.mockClear();
    await act(async () => {
      tree.update(propsFor(false));
    });

    const call = flatListScrollToIndexMock.mock.calls.at(-1)?.[0];
    expect(call).toBeTruthy();
    const normalData = flatListPropsSpy.mock.calls.at(-1)?.[0].data;

    expect(normalData[call.index].task.id).toBe('task-11');

    act(() => {
      tree.unmount();
    });
  });

  it('uses a single self-scrolling draggable list when a section-less project owns the scroll', async () => {
    const longTaskList = Array.from({ length: 130 }, (_, index) => makeTask(
      `task-${index}`,
      `Task ${index}`,
      { order: index },
    ));
    let tree!: ReturnType<typeof create>;

    await act(async () => {
      tree = create(
        <TaskList
          project={{ id: project.id, enableReorder: true, reorderMode: true }}
          showHeader={false}
          statusFilter="all"
          taskSource={longTaskList}
          title={project.title}
        />,
      );
    });


    expect(tree.root.findAllByType('NestableDraggableFlatList' as unknown as React.ElementType)).toHaveLength(0);

    const draggableList = tree.root.findByType('DraggableFlatList' as unknown as React.ElementType);
    expect(draggableList.props.data).toHaveLength(longTaskList.length);
    expect(draggableList.props.scrollEnabled).not.toBe(false);
    expect(draggableList.props.animationConfig).toEqual(expect.objectContaining({
      overshootClamping: true,
    }));

    act(() => {
      tree.unmount();
    });
  });
});
