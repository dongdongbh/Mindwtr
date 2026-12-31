import { afterEach, describe, it, expect } from 'vitest';
import { getTaskDateCoherenceIssues } from './task-date-coherence';
import { mergeParsedProcessInboxFields } from './process-inbox-workflow';
import { configureDateFormatting } from './date';
import type { Area, Person, Project, Task } from './types';
import { buildQuickAddParseOptions, getQuickAddProjectInitialProps, parseProcessInboxTitleInput, parseProjectNextActionInput, parseQuickAdd, parseQuickAddDateCommands, planQuickAddOneTask, splitQuickAddBulkLines } from './quick-add';

describe('quick-add', () => {
    it('splits bulk quick-add text into trimmed nonblank lines', () => {
        expect(splitQuickAddBulkLines('  Email Bob  \r\nCall Alice\nReview notes +Work  ')).toEqual([
            'Email Bob',
            'Call Alice',
            'Review notes +Work',
        ]);
        expect(splitQuickAddBulkLines('WeCom message one\r\n  \r\nWeCom message two')).toEqual([
            'WeCom message one WeCom message two',
        ]);
        expect(splitQuickAddBulkLines('One task only')).toEqual(['One task only']);
        expect(splitQuickAddBulkLines(' \n\t\r\n ')).toEqual([]);
    });

    describe('planQuickAddOneTask (#1686)', () => {
        it('keeps the first line as the Quick Add text and the other lines as the note', () => {
            expect(planQuickAddOneTask('Plan trip\nBook flights\n  Pack bags')).toEqual({
                text: 'Plan trip',
                note: 'Book flights\n  Pack bags',
            });
        });

        it('leaves Quick Add tokens on the first line for the normal parse', () => {
            const now = new Date('2025-01-01T10:00:00Z');
            const plan = planQuickAddOneTask('Call Bob @phone #work /due:tomorrow\n@not-a-context #not-a-tag /due:never');
            expect(plan).toEqual({ text: 'Call Bob @phone #work /due:tomorrow', note: '@not-a-context #not-a-tag /due:never' });
            const parsed = parseQuickAdd(plan.text, undefined, now);
            expect(parsed.title).toBe('Call Bob');
            expect(parsed.props.contexts).toEqual(['@phone']);
            expect(parsed.props.tags).toEqual(['#work']);
            expect(parsed.props.dueDate).toBeTruthy();
        });

        it('gives the note everything after /note: across all lines', () => {
            expect(planQuickAddOneTask('Meeting @office /NOTE: first point\nsecond /due:friday\n  third')).toEqual({
                text: 'Meeting @office',
                note: 'first point\nsecond /due:friday\n  third',
            });
            expect(planQuickAddOneTask('Draft\nreport /note:\nline one\nline two')).toEqual({
                text: 'Draft report',
                note: 'line one\nline two',
            });
            expect(planQuickAddOneTask('Literal \\/note: stays\nsecond')).toEqual({
                text: 'Literal \\/note: stays',
                note: 'second',
            });
        });

        it('skips leading blank lines and normalizes Windows line endings', () => {
            expect(planQuickAddOneTask('\r\n  \r\nTitle line\r\nbody one\r\n\r\nbody two\r\n')).toEqual({
                text: 'Title line',
                note: 'body one\n\nbody two',
            });
            expect(planQuickAddOneTask('Title\rbody')).toEqual({ text: 'Title', note: 'body' });
        });

        it('adds the split note after a note the user already typed', () => {
            expect(planQuickAddOneTask('Title\nline two', '  typed note  ')).toEqual({ text: 'Title', note: 'typed note\nline two' });
            expect(planQuickAddOneTask('Title only', 'typed note')).toEqual({ text: 'Title only', note: 'typed note' });
            expect(planQuickAddOneTask(' \n ')).toEqual({ text: '', note: '' });
        });

        it('keeps a very long paste whole', () => {
            const body = Array.from({ length: 5000 }, (_, index) => `line ${index} /due:never @x`);
            const plan = planQuickAddOneTask(['Long paste', ...body].join('\n'));
            expect(plan.text).toBe('Long paste');
            expect(plan.note.split('\n')).toEqual(body);
            const noted = planQuickAddOneTask(`Long /note: ${'word '.repeat(50_000)}\n${body.join('\n')}`);
            expect(noted.text).toBe('Long');
            expect(noted.note.split('\n')).toHaveLength(5001);
        });
    });

    it('trims a trailing hyphen or dash before a detected date, and nothing between } and the dashes', () => {
        const now = new Date('2025-01-01T10:00:00Z');

        for (const sep of [' - ', ' – ', ' — ', ' -- ', '- ']) {
            const result = parseQuickAdd(`Pay rent${sep}tomorrow`, undefined, now);
            expect(result.detectedDate?.titleWithoutDate).toBe('Pay rent');
        }


        expect(parseQuickAdd('Fix bug ~ tomorrow', undefined, now).detectedDate?.titleWithoutDate).toBe('Fix bug ~');
        expect(parseQuickAdd('Fix bug } tomorrow', undefined, now).detectedDate?.titleWithoutDate).toBe('Fix bug');
    });

    it('parses status, due, note, tags, contexts', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const result = parseQuickAdd('Call mom @phone #family /next /due:tomorrow 5pm /note:ask about trip', undefined, now);

        expect(result.title).toBe('Call mom');
        expect(result.props.status).toBe('next');
        expect(result.props.contexts).toEqual(['@phone']);
        expect(result.props.tags).toEqual(['#family']);
        expect(result.props.description).toBe('ask about trip');
        const expectedLocal = new Date(2025, 0, 2, 17, 0, 0, 0).toISOString();
        expect(result.props.dueDate).toBe(expectedLocal);
    });

    it('leaves an email address alone instead of reading its @ as a context (#1087)', () => {
        const now = new Date('2026-08-27T10:00:00Z');
        const result = parseQuickAdd('Email bob@example.com', undefined, now);

        expect(result.title).toBe('Email bob@example.com');
        expect(result.props.contexts ?? []).toEqual([]);
    });

    it('only opens a context or tag at a word start (#1087)', () => {
        const now = new Date('2026-08-27T10:00:00Z');

        const url = parseQuickAdd('Read https://example.com/docs#install', undefined, now);
        expect(url.title).toBe('Read https://example.com/docs#install');
        expect(url.props.tags ?? []).toEqual([]);


        const mixed = parseQuickAdd('Email bob@example.com @phone #followup', undefined, now);
        expect(mixed.title).toBe('Email bob@example.com');
        expect(mixed.props.contexts).toEqual(['@phone']);
        expect(mixed.props.tags).toEqual(['#followup']);
    });

    it.each([
        ['@"Two words" Call him', 'contexts', '@Two words', 'Call him'],
        ['#"x y" Call /due:tomorrow', 'tags', '#x y', 'Call'],
        ['@“Two words” Call him', 'contexts', '@Two words', 'Call him'],
        ['@”Two words” Call him', 'contexts', '@Two words', 'Call him'],
        ['@„Two words“ Call him', 'contexts', '@Two words', 'Call him'],
    ] as const)('a quoted token %s ends at its closing quote', (input, field, token, title) => {
        const result = parseQuickAdd(input, undefined, new Date('2026-10-21T10:00:00Z'));
        expect(result.props[field]).toEqual([token]);
        expect(result.title).toBe(title);
    });

    it.each([
        ['@person/todd Call', 'contexts', '@person/todd', 'Call'],
        ['Call @place/bank/main today-ish', 'contexts', '@place/bank/main', 'Call today-ish'],
        ['#area/sub-1 Call', 'tags', '#area/sub-1', 'Call'],
        ['@Büro/Raum_2, Call', 'contexts', '@Büro/Raum_2', ', Call'],
    ] as const)('parses an unknown hierarchical token in %s as one token (#1428)', (input, field, token, title) => {
        const result = parseQuickAdd(input, undefined, new Date('2026-10-21T10:00:00Z'));
        expect(result.props[field]).toEqual([token]);
        expect(result.title).toBe(title);
    });

    it('a typed hierarchical token outranks a known parent token', () => {
        const result = parseQuickAdd('@work/office Call', undefined, new Date('2026-10-21T10:00:00Z'), undefined, { knownContexts: ['@work'] });
        expect(result.props.contexts).toEqual(['@work/office']);
        expect(result.title).toBe('Call');
    });

    it.each([
        ['@a/ Call', ['@a'], '/ Call'],
        ['@a//b Call', ['@a'], '//b Call'],
        ['@a/b/ Call', ['@a'], '/b/ Call'],
        ['@work /due:tomorrow', ['@work'], ''],
    ])('keeps the old reading of a malformed path %s', (input, contexts, title) => {
        const result = parseQuickAdd(input, undefined, new Date('2026-10-21T10:00:00Z'));
        expect(result.props.contexts).toEqual(contexts);
        expect(result.title).toBe(title);
    });

    it.each([
        'Read https://x.com/@a/b',
        'Read https://x.com/#a/b',
        'Email a@b.com',
        'Email a@b/c.com',
    ])('leaves %s alone (no hierarchical token mid-word)', (input) => {
        const result = parseQuickAdd(input, undefined, new Date('2026-10-21T10:00:00Z'));
        expect(result.title).toBe(input);
        expect(result.props.contexts ?? []).toEqual([]);
        expect(result.props.tags ?? []).toEqual([]);
    });

    it('parses focus quick-add tokens and implies next when no status is supplied', () => {
        const result = parseQuickAdd('Call plumber /* focus');

        expect(result.title).toBe('Call plumber');
        expect(result.props.status).toBe('next');
        expect(result.props.isFocusedToday).toBe(true);
    });

    it('keeps explicit status when parsing focus quick-add tokens', () => {
        const result = parseQuickAdd('Review someday idea /someday /*');

        expect(result.title).toBe('Review someday idea');
        expect(result.props.status).toBe('someday');
        expect(result.props.isFocusedToday).toBe(true);
    });

    describe('/reference status token (#1093)', () => {
        const now = new Date('2026-08-28T10:00:00Z');

        it('files a capture straight to Reference', () => {
            const result = parseQuickAdd('German grammar acceptance-criteria template /reference', undefined, now);

            expect(result.title).toBe('German grammar acceptance-criteria template');
            expect(result.props.status).toBe('reference');
        });

        it('combines with the project, area, context and tag tokens', () => {
            const projects = [{ id: 'p1', title: 'German', status: 'active' } as Project];
            const areas = [{ id: 'a1', name: 'Learning' } as Area];
            const result = parseQuickAdd(
                'Grammar sheet /reference +German !Learning @desk #language',
                projects,
                now,
                areas,
            );

            expect(result.title).toBe('Grammar sheet');
            expect(result.props.status).toBe('reference');
            expect(result.props.projectId).toBe('p1');
            expect(result.props.areaId).toBe('a1');
            expect(result.props.contexts).toEqual(['@desk']);
            expect(result.props.tags).toEqual(['#language']);
        });

        it('keeps an escaped token as literal text', () => {
            const result = parseQuickAdd('Explain \\/reference in the docs', undefined, now);

            expect(result.title).toBe('Explain /reference in the docs');
            expect(result.props.status).toBeUndefined();
        });

        it('never reads the bare word or a URL path as a status', () => {
            const bare = parseQuickAdd('File the reference manual', undefined, now);
            expect(bare.title).toBe('File the reference manual');
            expect(bare.props.status).toBeUndefined();

            const url = parseQuickAdd('Read https://example.com/reference', undefined, now);
            expect(url.title).toBe('Read https://example.com/reference');
            expect(url.props.status).toBeUndefined();

            const suffixed = parseQuickAdd('Read the /reference-guide chapter', undefined, now);
            expect(suffixed.title).toBe('Read the /reference-guide chapter');
            expect(suffixed.props.status).toBeUndefined();
        });
    });

    it('parses energy quick-add commands', () => {
        const result = parseQuickAdd('Draft proposal /energy:High /next');

        expect(result.title).toBe('Draft proposal');
        expect(result.props.energyLevel).toBe('high');
        expect(result.props.status).toBe('next');
    });

    it('keeps parsing later energy commands after a note', () => {
        const result = parseQuickAdd('Call mom /note:ask about trip /energy:low /next');

        expect(result.title).toBe('Call mom');
        expect(result.props.description).toBe('ask about trip');
        expect(result.props.energyLevel).toBe('low');
        expect(result.props.status).toBe('next');
    });

    it('parses priority quick-add commands', () => {
        const result = parseQuickAdd('Draft proposal /priority:High /next');

        expect(result.title).toBe('Draft proposal');
        expect(result.props.priority).toBe('high');
        expect(result.props.status).toBe('next');
    });

    it('keeps parsing later priority commands after a note', () => {
        const result = parseQuickAdd('Call mom /note:ask about trip /priority:urgent /next');

        expect(result.title).toBe('Call mom');
        expect(result.props.description).toBe('ask about trip');
        expect(result.props.priority).toBe('urgent');
        expect(result.props.status).toBe('next');
    });

    it('recognizes a priority command mid-title and straight after a note', () => {
        const midTitle = parseQuickAdd('Call plumber /priority:high about the leak');
        expect(midTitle.title).toBe('Call plumber about the leak');
        expect(midTitle.props.priority).toBe('high');

        const afterNote = parseQuickAdd('Call plumber /note:some text /priority:high');
        expect(afterNote.title).toBe('Call plumber');
        expect(afterNote.props.description).toBe('some text');
        expect(afterNote.props.priority).toBe('high');
    });


    it('ends a preceding /link: value at the priority command', () => {
        const result = parseQuickAdd('Call plumber /link:https://example.com /priority:high');

        expect(result.title).toBe('Call plumber');
        expect(result.props.priority).toBe('high');
        expect(result.props.attachments).toHaveLength(1);
    });

    it('leaves an unknown priority level in the title', () => {
        const result = parseQuickAdd('Draft proposal /priority:asap');

        expect(result.title).toBe('Draft proposal /priority:asap');
        expect(result.props.priority).toBeUndefined();
    });

    it('leaves /priority: in the title when the Priorities feature is off (#1107)', () => {
        const options = buildQuickAddParseOptions({ features: { priorities: false } });
        const result = parseQuickAdd('Draft proposal /priority:high /next', undefined, undefined, undefined, options);

        expect(result.title).toBe('Draft proposal /priority:high');
        expect(result.props.priority).toBeUndefined();
        expect(result.props.status).toBe('next');
    });

    it('reads /q1 to /q4 as quadrant priorities only while the Eisenhower matrix is on (#1179)', () => {
        const on = buildQuickAddParseOptions({ features: { matrix: true } });
        expect(on.parseMatrixPriority).toBe(true);
        expect(['/q1', '/Q2', '/q3', '/q4'].map((token) => parseQuickAdd(`Call Sam ${token} /next`, undefined, undefined, undefined, on).props.priority))
            .toEqual(['urgent', 'high', 'medium', 'low']);
        expect(parseQuickAdd('Call Sam /q1', undefined, undefined, undefined, on).title).toBe('Call Sam');
        expect(parseQuickAdd('Call Sam /q5 /q12', undefined, undefined, undefined, on)).toMatchObject({ title: 'Call Sam /q5 /q12', props: {} });
        expect(parseQuickAdd('Call Sam /priority:low /q1', undefined, undefined, undefined, on).props.priority).toBe('low');
        const noted = parseQuickAdd('Call Sam /note:ask about the lease /q2', undefined, undefined, undefined, on);
        expect(noted.title).toBe('Call Sam');
        expect(noted.props.priority).toBe('high');
        expect(noted.props.description).toBe('ask about the lease');

        for (const off of [buildQuickAddParseOptions({}), buildQuickAddParseOptions({ features: { priorities: false, matrix: true } })]) {
            expect(off.parseMatrixPriority).toBe(false);
            const result = parseQuickAdd('Call Sam /q1', undefined, undefined, undefined, off);
            expect(result.title).toBe('Call Sam /q1');
            expect(result.props.priority).toBeUndefined();
        }
    });

    it('still parses /priority: when the feature is on or unset (#1107)', () => {
        expect(buildQuickAddParseOptions({ features: { priorities: true } }).parsePriority).toBe(true);
        expect(buildQuickAddParseOptions({}).parsePriority).toBe(true);

        const result = parseQuickAdd(
            'Draft proposal /priority:high',
            undefined,
            undefined,
            undefined,
            buildQuickAddParseOptions({}),
        );
        expect(result.props.priority).toBe('high');
    });

    it('leaves the clarify merge without a priority while the feature is off (#1107)', () => {
        const options = buildQuickAddParseOptions({ features: { priorities: false } });
        const parsed = parseQuickAdd('Draft proposal /priority:high @phone', undefined, undefined, undefined, options);
        const fields = mergeParsedProcessInboxFields({ contexts: ['home'] }, parsed.props);

        expect(parsed.title).toBe('Draft proposal /priority:high');
        expect(fields.priority).toBeUndefined();
        expect(fields.contexts).toEqual(['home', '@phone']);
    });

    it('parses a priority command mixed with a date command and a context', () => {
        const now = new Date(2026, 7, 31, 9, 0, 0);
        const result = parseQuickAdd('Call plumber about leak /due:friday @phone /priority:high', undefined, now);

        expect(result.title).toBe('Call plumber about leak');
        expect(result.props.priority).toBe('high');
        expect(result.props.contexts).toEqual(['@phone']);
        expect(result.props.dueDate).toBeTruthy();
    });

    it('parses URL notes into the description field', () => {
        const now = new Date('2026-03-30T10:00:00Z');
        const result = parseQuickAdd('Check website /note:https://example.com', undefined, now);

        expect(result.title).toBe('Check website');
        expect(result.props.description).toBe('https://example.com');
    });

    it('keeps parsing later commands after a URL note', () => {
        const now = new Date('2026-03-30T10:00:00Z');
        const result = parseQuickAdd('Check website /note:https://example.com /next', undefined, now);

        expect(result.title).toBe('Check website');
        expect(result.props.description).toBe('https://example.com');
        expect(result.props.status).toBe('next');
    });

    it('parses a link command into a link attachment without consuming later commands', () => {
        const now = new Date('2026-03-30T10:00:00Z');
        const result = parseQuickAdd(
            'Read source /link:https://example.com/docs#section /next @desk',
            undefined,
            now
        );

        expect(result.title).toBe('Read source');
        expect(result.props.status).toBe('next');
        expect(result.props.contexts).toEqual(['@desk']);
        expect(result.props.tags).toBeUndefined();
        expect(result.props.attachments).toEqual([
            expect.objectContaining({
                createdAt: now.toISOString(),
                kind: 'link',
                title: 'example.com/docs',
                updatedAt: now.toISOString(),
                uri: 'https://example.com/docs#section',
            }),
        ]);
        expect(result.props.attachments?.[0]?.id).toEqual(expect.any(String));
    });

    it('keeps URI-style link commands as lightweight link attachments', () => {
        const now = new Date('2026-03-30T10:00:00Z');
        const result = parseQuickAdd(
            'Email Alex /link:mailto:alex@example.com /note:Ask for the update',
            undefined,
            now
        );

        expect(result.title).toBe('Email Alex');
        expect(result.props.contexts).toBeUndefined();
        expect(result.props.description).toBe('Ask for the update');
        expect(result.props.attachments?.[0]).toEqual(expect.objectContaining({
            kind: 'link',
            title: 'alex@example.com',
            uri: 'mailto:alex@example.com',
        }));
    });

    it('supports labeled link commands', () => {
        const now = new Date('2026-03-30T10:00:00Z');
        const result = parseQuickAdd('Review plan /link:Sprint Plan | https://example.com/doc', undefined, now);

        expect(result.title).toBe('Review plan');
        expect(result.props.attachments?.[0]).toEqual(expect.objectContaining({
            kind: 'link',
            title: 'Sprint Plan',
            uri: 'https://example.com/doc',
        }));
    });

    it('keeps due commands date-only when no time is explicit', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const result = parseQuickAdd(
            'Review proposal /start:tomorrow /review:friday /due:next week',
            undefined,
            now
        );

        expect(result.title).toBe('Review proposal');
        expect(result.props.startTime).toBe('2025-01-02');
        expect(result.props.reviewAt).toBe('2025-01-03');
        expect(result.props.dueDate).toBe('2025-01-08');
    });

    describe('date commands beside project tokens', () => {
        const now = new Date(2026, 8, 27, 10);
        const projects = [
            { id: 'p1', title: 'Project', status: 'active' } as Project,
            { id: 'p2', title: 'Project Name', status: 'active' } as Project,
        ];

        it.each([
            ['+Project', 'Task', 'p1', undefined],
            ['+Project Name', 'Task', 'p2', undefined],
            ['+Project Name extra', 'Task extra', 'p2', undefined],
            ['+New Project', 'Task', undefined, 'New Project'],
            ['+"New Project" extra', 'Task extra', undefined, 'New Project'],
            ["+'New Project' extra", 'Task extra', undefined, 'New Project'],
            ['+“New Project” extra', 'Task extra', undefined, 'New Project'],
            ['/project:p1', 'Task', 'p1', undefined],
        ])('keeps review dates independent of project order: %s', (token, title, projectId, projectTitle) => {
            for (const input of [`Task /review:today ${token}`, `Task ${token} /review:today`]) {
                const result = parseQuickAdd(input, projects, now);
                expect(result.invalidDateCommands).toBeUndefined();
                expect(result.title).toBe(title);
                expect(result.props).toEqual({ reviewAt: '2026-09-27', ...(projectId ? { projectId } : {}) });
                expect(result.projectTitle).toBe(projectTitle);
            }
        });

        it.each([
            ['start', 'startTime'],
            ['due', 'dueDate'],
            ['review', 'reviewAt'],
        ] as const)('keeps multi-word /%s dates with and without a project', (command, field) => {
            for (const suffix of ['', ' +Project']) {
                const result = parseQuickAdd(`Task /${command}:in 3 days${suffix}`, projects, now);
                expect(result.title).toBe('Task');
                expect(result.invalidDateCommands).toBeUndefined();
                expect(result.props).toEqual({ [field]: '2026-09-30', ...(suffix ? { projectId: 'p1' } : {}) });
            }
        });

        it('keeps explicit times and the following slash commands after a project', () => {
            const result = parseQuickAdd('Task /review:tomorrow at 3pm +Project /due:in 3 days /next', projects, now, undefined, {
                defaultScheduleTime: '09:30',
            });
            expect(result.title).toBe('Task');
            expect(result.invalidDateCommands).toBeUndefined();
            expect(result.props).toEqual({
                reviewAt: new Date(2026, 8, 28, 15).toISOString(),
                dueDate: '2026-09-30',
                projectId: 'p1',
                status: 'next',
            });
        });

        it.each([
            ['+0200', '2026-09-27T13:00:00.000Z'],
            ['+02:00', '2026-09-27T13:00:00.000Z'],
            ['+05:30', '2026-09-27T09:30:00.000Z'],
            ['-0400', '2026-09-27T19:00:00.000Z'],

            ['+02:99', '2026-09-27T11:21:00.000Z'],
        ])('keeps an accepted UTC offset %s before a project', (offset, reviewAt) => {
            for (const suffix of ['', ' +Project']) {
                const result = parseQuickAdd(`Task /review:today at 3pm ${offset}${suffix}`, projects, now);
                expect(result.title).toBe('Task');
                expect(result.invalidDateCommands).toBeUndefined();
                expect(result.props).toEqual({ reviewAt, ...(suffix ? { projectId: 'p1' } : {}) });
            }
        });

        it.each([
            ['start', 'startTime'],
            ['due', 'dueDate'],
            ['review', 'reviewAt'],
        ] as const)('rejects malformed numeric offsets in /%s instead of treating them as projects', (command, field) => {
            for (const offset of ['+2500', '+9999', '+02:0', '+02:']) {
                for (const suffix of ['', ' +Project']) {
                    const value = `today at 3pm ${offset}${suffix}`;
                    const result = parseQuickAdd(`Task /${command}:${value}`, projects, now);
                    expect(result.props[field]).toBeUndefined();
                    expect(result.invalidDateCommands).toEqual([`/${command}:${value}`]);
                }
            }
        });

        it('keeps numeric project names when the date has no explicit time or the project is delimited', () => {
            const dateOnly = parseQuickAdd('Task /review:today +2500', projects, now);
            expect(dateOnly.invalidDateCommands).toBeUndefined();
            expect(dateOnly.props.reviewAt).toBe('2026-09-27');
            expect(dateOnly.projectTitle).toBe('2500');
            expect(dateOnly.title).toBe('Task');

            const quoted = parseQuickAdd('Task /review:today at 3pm +"2500"', projects, now);
            expect(quoted.invalidDateCommands).toBeUndefined();
            expect(quoted.props.reviewAt).toBe(new Date(2026, 8, 27, 15).toISOString());
            expect(quoted.projectTitle).toBe('2500');
            expect(quoted.title).toBe('Task');

            const explicit = parseQuickAdd('Task /review:today at 3pm /project:2500', projects, now);
            expect(explicit.invalidDateCommands).toBeUndefined();
            expect(explicit.props).toEqual({ reviewAt: new Date(2026, 8, 27, 15).toISOString(), projectId: '2500' });
            expect(explicit.title).toBe('Task');
        });

        it.each(['+Project', '@home', '#urgent', '!Area', '%Person', '/next'])('leaves %s intact in the date-only parser', (token) => {
            const result = parseQuickAddDateCommands(`Task /review:today ${token}`, now);
            expect(result.title).toBe(`Task ${token}`);
            expect(result.props).toEqual({ reviewAt: '2026-09-27' });
            expect(result.invalidDateCommands).toBeUndefined();
        });

        it('still rejects an invalid date before a project or an escaped project marker', () => {
            const invalid = parseQuickAdd('Task /review:today garbage +Project', projects, now);
            expect(invalid.props.reviewAt).toBeUndefined();
            expect(invalid.invalidDateCommands).toEqual(['/review:today garbage +Project']);
            const missing = parseQuickAdd('Task /review: +Project', projects, now);
            expect(missing.props.reviewAt).toBeUndefined();
            expect(missing.invalidDateCommands).toEqual(['/review:+Project']);
            const escaped = parseQuickAddDateCommands(String.raw`Task /review:today \+Project`, now);
            expect(escaped.title).toBe('Task /review:today +Project');
            expect(escaped.props).toEqual({});
            expect(escaped.invalidDateCommands).toHaveLength(1);
        });
    });

    it('uses default schedule time for start and review commands without explicit time', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const result = parseQuickAdd(
            'Review proposal /start:tomorrow /review:friday /due:next week',
            undefined,
            now,
            undefined,
            { defaultScheduleTime: '09:30' },
        );

        const relativeResult = parseQuickAdd('Task /start: 1d', undefined, now, undefined, {
            defaultScheduleTime: '09:30',
        });

        expect(result.title).toBe('Review proposal');
        expect(result.props.startTime).toBe(new Date(2025, 0, 2, 9, 30, 0, 0).toISOString());
        expect(result.props.reviewAt).toBe(new Date(2025, 0, 3, 9, 30, 0, 0).toISOString());
        expect(result.props.dueDate).toBe('2025-01-08');
        expect(relativeResult.props.startTime).toBe(new Date(2025, 0, 2, 9, 30, 0, 0).toISOString());
    });

    it('keeps explicit quick-add times ahead of the default schedule time', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const result = parseQuickAdd(
            'Review proposal /start:tomorrow 2:15pm /review:friday 11am',
            undefined,
            now,
            undefined,
            { defaultScheduleTime: '09:30' },
        );

        expect(result.props.startTime).toBe(new Date(2025, 0, 2, 14, 15, 0, 0).toISOString());
        expect(result.props.reviewAt).toBe(new Date(2025, 0, 3, 11, 0, 0, 0).toISOString());
    });

    it('parses abbreviated weekday commands like /start:mon', () => {
        const now = new Date('2026-02-27T09:40:00Z');
        const result = parseQuickAdd('Task /start:mon', undefined, now);
        expect(result.props.startTime).toBe('2026-03-02');
        expect(result.invalidDateCommands).toBeUndefined();
    });

    it('exposes date incoherence from parsed quick-add dates without changing the dates', () => {
        const now = new Date('2026-04-20T09:40:00Z');
        const result = parseQuickAdd('Task /due:tomorrow /start:friday', undefined, now);

        expect(result.props.dueDate).toBe('2026-04-21');
        expect(result.props.startTime).toBe('2026-04-24');
        expect(getTaskDateCoherenceIssues(result.props)).toEqual([{
            code: 'start_after_due',
            field: 'startTime',
            relatedField: 'dueDate',
        }]);
    });

    it('reports invalid date commands instead of silently dropping them', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const result = parseQuickAdd('Task /start:monx /due:tomorrow', undefined, now);
        expect(result.invalidDateCommands).toEqual(['/start:monx']);
        expect(result.props.startTime).toBeUndefined();
        expect(result.props.dueDate).toBe('2025-01-02');
    });

    it('parses date commands without stripping unrelated quick-add tokens', () => {
        const now = new Date('2026-04-13T10:00:00Z');
        const result = parseQuickAddDateCommands(
            'Review talk @school #urgent /start:tomorrow /due:friday 2pm /review:next monday',
            now
        );

        expect(result.title).toBe('Review talk @school #urgent');
        expect(result.props.startTime).toBe('2026-04-14');
        expect(result.props.dueDate).toBe(new Date(2026, 3, 17, 14, 0, 0, 0).toISOString());
        expect(result.props.reviewAt).toBe('2026-04-20');
    });

    it('keeps invalid date commands in the title-only parser output', () => {
        const now = new Date('2026-04-13T10:00:00Z');
        const result = parseQuickAddDateCommands('Task /due:2026-04-31', now);

        expect(result.title).toBe('Task /due:2026-04-31');
        expect(result.invalidDateCommands).toEqual(['/due:2026-04-31']);
        expect(result.props.dueDate).toBeUndefined();
    });

    it('parses relative due dates with numbers without treating numbers as time tokens', () => {
        const now = new Date('2026-03-01T10:30:00Z');
        const result = parseQuickAdd('Task /due:in 3 days', undefined, now);
        expect(result.invalidDateCommands).toBeUndefined();
        expect(result.props.dueDate).toBe('2026-03-04');
    });

    it('parses ISO due dates as date-only without corrupting the date token', () => {
        const now = new Date('2026-03-01T10:30:00Z');
        const result = parseQuickAdd('Task /due:2026-03-15', undefined, now);
        expect(result.invalidDateCommands).toBeUndefined();
        expect(result.props.dueDate).toBe('2026-03-15');
    });

    it('parses richer chrono expressions in explicit date commands', () => {
        const now = new Date('2026-04-06T10:00:00Z');
        const result = parseQuickAdd('Call dentist /due:next friday at 3pm', undefined, now);

        expect(result.invalidDateCommands).toBeUndefined();
        expect(result.props.dueDate).toBe(new Date(2026, 3, 17, 15, 0, 0, 0).toISOString());
    });

    it('keeps explicit calendar due dates date-only without a time', () => {
        const now = new Date('2026-02-01T10:00:00Z');
        const result = parseQuickAdd('Submit report /due:march 15', undefined, now);

        expect(result.invalidDateCommands).toBeUndefined();
        expect(result.props.dueDate).toBe('2026-03-15');
    });

    it('detects a trailing natural-language due date without auto-applying it in core', () => {
        const now = new Date('2026-04-06T10:00:00Z');
        const result = parseQuickAdd('Call mom tomorrow at 3pm @phone /next', undefined, now);

        expect(result.title).toBe('Call mom tomorrow at 3pm');
        expect(result.props.status).toBe('next');
        expect(result.props.contexts).toEqual(['@phone']);
        expect(result.props.dueDate).toBeUndefined();
        expect(result.detectedDate).toEqual({
            date: new Date(2026, 3, 7, 15, 0, 0, 0).toISOString(),
            matchedText: 'tomorrow at 3pm',
            titleWithoutDate: 'Call mom',
        });
    });

    it('does not auto-detect dates from the middle of the title', () => {
        const now = new Date('2026-04-06T10:00:00Z');
        const result = parseQuickAdd('Call March about the report', undefined, now);

        expect(result.title).toBe('Call March about the report');
        expect(result.detectedDate).toBeUndefined();
    });

    it('does not auto-detect pure time-only suffixes', () => {
        const now = new Date('2026-04-06T10:00:00Z');
        const result = parseQuickAdd('Task at 3', undefined, now);

        expect(result.title).toBe('Task at 3');
        expect(result.detectedDate).toBeUndefined();
    });

    it('does not auto-detect when the entire title is just a date phrase', () => {
        const now = new Date('2026-04-06T10:00:00Z');
        const result = parseQuickAdd('tomorrow', undefined, now);

        expect(result.title).toBe('tomorrow');
        expect(result.detectedDate).toBeUndefined();
    });

    it('does not auto-detect bare month names at the end of the title', () => {
        const now = new Date('2026-04-06T10:00:00Z');
        const result = parseQuickAdd('Call March', undefined, now);

        expect(result.title).toBe('Call March');
        expect(result.detectedDate).toBeUndefined();
    });

    describe('dates outside the years 1 to 9999', () => {
        afterEach(() => configureDateFormatting({}));

        it.each([
            ['en', 'Open task 4292299D'],
            ['en', 'Trip 9999999w'],
            ['en', 'Trip 99999999w'],
            ['en', 'Trip 99999mo'],
            ['en', 'Trip 99999y'],
            ['en', 'Trip in 99999 years at 5pm'],
            ['en', 'Trip 4292299 days ago'],
            ['de', 'Reise in 99999 Jahren'],
            ['es', 'Viaje en 9999999 días'],
            ['fr', 'Voyage dans 99999 ans'],
            ['it', 'Viaggio 99999 anni'],
            ['nl', 'Reis over 99999 jaar'],
            ['ru', 'Поездка через 99999 лет'],
            ['zh', '旅行 9999999天后'],
            ['zh-Hant', '旅行 99999年後'],
        ] as const)('keeps "%s: %s" as plain title text', (language, input) => {
            configureDateFormatting({ language });
            const result = parseQuickAdd(input, undefined, new Date('2026-12-27T12:00:00'));

            expect(result.title).toBe(input);
            expect(result.props).toEqual({});
            expect(result.detectedDate).toBeUndefined();
        });

        it('reports a date command as invalid instead of storing it', () => {
            const result = parseQuickAdd('Trip /due:4292299d', undefined, new Date('2026-12-27T12:00:00'));

            expect(result.props.dueDate).toBeUndefined();
            expect(result.invalidDateCommands).toEqual(['/due:4292299d']);
        });

        it.each(['start', 'review'] as const)('keeps the last day of the year 9999 without the default time when the time passes it (/%s)', (command) => {
            const zone = process.env.TZ;
            process.env.TZ = 'America/New_York';
            try {
                const parse = (defaultScheduleTime: string) => {
                    const { props } = parseQuickAdd(`Trip /${command}:9999-12-31`, undefined, new Date('2026-12-27T12:00:00'), undefined, { defaultScheduleTime });
                    return command === 'start' ? props.startTime : props.reviewAt;
                };
                expect(parse('23:00')).toBe('9999-12-31');
                expect(parse('09:00')).toBe('9999-12-31T14:00:00.000Z');
            } finally {
                if (zone === undefined) delete process.env.TZ;
                else process.env.TZ = zone;
            }
        });

        it('still reads far dates up to the year 9999', () => {
            const now = new Date('2026-12-27T12:00:00');

            expect(parseQuickAdd('Trip 12/31/9999', undefined, now).detectedDate?.date).toBe('9999-12-31');
            expect(parseQuickAdd('Trip 9999d', undefined, now).detectedDate?.date).toBe('2054-05-13');
        });
    });

    it('strips unicode dashes before an auto-detected trailing date', () => {
        const now = new Date('2026-04-16T10:00:00Z');
        const result = parseQuickAdd('Tax deadline — April 15', undefined, now);

        expect(result.detectedDate).toEqual({
            date: '2027-04-15',
            matchedText: 'April 15',
            titleWithoutDate: 'Tax deadline',
        });
    });

    it('skips trailing NLP detection when an explicit due command is present', () => {
        const now = new Date('2026-04-06T10:00:00Z');
        const result = parseQuickAdd('Call mom tomorrow /due:friday', undefined, now);

        expect(result.props.dueDate).toBe('2026-04-10');
        expect(result.detectedDate).toBeUndefined();
        expect(result.title).toBe('Call mom tomorrow');
    });


    describe('slash dates follow the date format setting (#1006)', () => {
        afterEach(() => {
            configureDateFormatting({});
        });

        it('parses day-first under the dmy setting', () => {
            configureDateFormatting({ dateFormat: 'dmy' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Pay rent /due:10/8', undefined, now);
            expect(result.props.dueDate).toContain('2026-08-10');
        });

        it('parses month-first under the mdy setting', () => {
            configureDateFormatting({ dateFormat: 'mdy' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Pay rent /due:10/8', undefined, now);
            expect(result.props.dueDate).toContain('2026-10-08');
        });

        it('applies day-first to trailing title dates too', () => {
            configureDateFormatting({ dateFormat: 'dmy' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Pay rent 10/8', undefined, now);
            expect(result.detectedDate?.date ?? result.props.dueDate).toContain('2026-08-10');
        });

        it('keeps unambiguous dot dates day-first in both modes', () => {
            configureDateFormatting({ dateFormat: 'mdy' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Pay rent /due:10.08.', undefined, now);
            expect(result.props.dueDate).toContain('2026-08-10');
        });
    });


    describe('locale-aware natural language dates (#1059)', () => {
        afterEach(() => {
            configureDateFormatting({});
        });

        it('detects a French bare date phrase', () => {
            configureDateFormatting({ language: 'fr' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Appeler le dentiste vendredi prochain', undefined, now);
            expect(result.detectedDate?.matchedText).toBe('vendredi prochain');
            expect(result.detectedDate?.titleWithoutDate).toBe('Appeler le dentiste');
        });

        it('detects a German bare date phrase', () => {
            configureDateFormatting({ language: 'de' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Zahnarzt anrufen nächsten Freitag', undefined, now);
            expect(result.detectedDate?.date).toBeTruthy();
            expect(result.detectedDate?.titleWithoutDate).toBe('Zahnarzt anrufen');
        });

        it('detects a Spanish bare date phrase', () => {
            configureDateFormatting({ language: 'es' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Llamar al dentista el próximo viernes', undefined, now);
            expect(result.detectedDate?.matchedText).toBe('próximo viernes');
            expect(result.detectedDate?.titleWithoutDate).toBe('Llamar al dentista');
        });


        it('drops the date-introducing words the Romance parsers exclude', () => {
            const now = new Date('2026-08-04T10:00:00');
            const cases: Array<{ language: 'es' | 'fr' | 'pt' | 'it'; input: string; title: string }> = [
                { language: 'es', input: 'Revisar informe el lunes', title: 'Revisar informe' },
                { language: 'es', input: 'Enviar informe para el 5 de septiembre', title: 'Enviar informe' },
                { language: 'fr', input: 'Revoir le rapport le lundi', title: 'Revoir le rapport' },
                { language: 'fr', input: 'Payer le loyer pour le 5 septembre', title: 'Payer le loyer' },
                { language: 'fr', input: 'Réunion au 12 septembre', title: 'Réunion' },
                { language: 'pt', input: 'Pagar aluguel no dia 5 de setembro', title: 'Pagar aluguel' },
                { language: 'pt', input: 'Revisar relatório na próxima segunda', title: 'Revisar relatório' },
                { language: 'it', input: 'Pagare affitto il 10 settembre', title: 'Pagare affitto' },
                { language: 'it', input: 'Rivedere report il prossimo lunedì', title: 'Rivedere report' },
                { language: 'it', input: 'Riunione per domani', title: 'Riunione' },
            ];
            for (const { language, input, title } of cases) {
                configureDateFormatting({ language });
                const result = parseQuickAdd(input, undefined, now);
                expect(result.detectedDate?.date, input).toBeTruthy();
                expect(result.detectedDate?.titleWithoutDate, input).toBe(title);
            }
        });

        it('keeps title words that only look like date-introducing words', () => {
            const now = new Date('2026-08-04T10:00:00');
            const cases: Array<{ language: 'es' | 'fr' | 'pt' | 'it'; input: string; title: string }> = [
                { language: 'es', input: 'Comprar leche del super mañana', title: 'Comprar leche del super' },
                { language: 'es', input: 'Preparar la charla para el equipo mañana', title: 'Preparar la charla para el equipo' },
                { language: 'fr', input: 'Acheter du pain demain', title: 'Acheter du pain' },
                { language: 'pt', input: 'Comprar pão amanhã', title: 'Comprar pão' },
            ];
            for (const { language, input, title } of cases) {
                configureDateFormatting({ language });
                const result = parseQuickAdd(input, undefined, now);
                expect(result.detectedDate?.titleWithoutDate, input).toBe(title);
            }
        });

        it('resolves a Simplified Chinese /due: command', () => {
            configureDateFormatting({ language: 'zh' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAddDateCommands('Buy groceries /due:明天', now);
            expect(result.props.dueDate).toBe('2026-08-05');
        });

        it('falls back to the English parser for an English phrase under a French UI', () => {
            configureDateFormatting({ language: 'fr' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Call dentist tomorrow', undefined, now);
            expect(result.detectedDate?.matchedText).toBe('tomorrow');
            expect(result.detectedDate?.titleWithoutDate).toBe('Call dentist');
        });

        it('does not auto-detect a bare month name under French', () => {
            configureDateFormatting({ language: 'fr' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Réunion budget mai', undefined, now);
            expect(result.title).toBe('Réunion budget mai');
            expect(result.detectedDate).toBeUndefined();
        });


        it('skips a bare Italian month name the locale parser matches', () => {
            configureDateFormatting({ language: 'it' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd('Rivedere budget maggio', undefined, now);
            expect(result.title).toBe('Rivedere budget maggio');
            expect(result.detectedDate).toBeUndefined();
        });


        it('skips inflected Russian bare month names', () => {
            configureDateFormatting({ language: 'ru' });
            const now = new Date('2026-08-04T10:00:00');
            for (const title of ['Отчет января', 'Отчет мар.', 'Отчет январь']) {
                const result = parseQuickAdd(title, undefined, now);
                expect(result.detectedDate).toBeUndefined();
                expect(result.title).toBe(title);
            }
        });

        it('keeps unsupported-locale UI languages English-only', () => {
            configureDateFormatting({ language: 'pl' });
            const now = new Date('2026-08-04T10:00:00');
            const english = parseQuickAdd('Call dentist tomorrow', undefined, now);
            expect(english.detectedDate?.matchedText).toBe('tomorrow');
            expect(english.detectedDate?.titleWithoutDate).toBe('Call dentist');

            const polish = parseQuickAdd('Zadzwon do dentysty jutro', undefined, now);
            expect(polish.detectedDate).toBeUndefined();
            expect(polish.title).toBe('Zadzwon do dentysty jutro');
        });

        it('resolves a French /due: command with a locale date word', () => {
            configureDateFormatting({ language: 'fr' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAddDateCommands('Payer le loyer /due:demain', now);
            expect(result.props.dueDate).toBe('2026-08-05');
        });

        it('keeps the dot-date parser on the locale chrono instance', () => {
            configureDateFormatting({ language: 'fr' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAddDateCommands('Payer le loyer /due:26.08.2026', now);
            expect(result.props.dueDate).toBe('2026-08-26');
        });

        it('naturalLanguageDates: false still suppresses bare detection under French', () => {
            configureDateFormatting({ language: 'fr' });
            const now = new Date('2026-08-04T10:00:00');
            const result = parseQuickAdd(
                'Appeler le dentiste vendredi prochain',
                undefined,
                now,
                undefined,
                { naturalLanguageDates: false },
            );
            expect(result.detectedDate).toBeUndefined();
            expect(result.title).toBe('Appeler le dentiste vendredi prochain');
        });
    });


    describe('locale numeric dates follow the date format setting', () => {
        afterEach(() => {
            configureDateFormatting({});
        });

        it('reads a day-first locale month-first under the mdy setting', () => {
            configureDateFormatting({ language: 'de', dateFormat: 'mdy' });
            const now = new Date('2026-08-04T10:00:00');
            expect(parseQuickAdd('Miete zahlen /due:10/8', undefined, now).props.dueDate).toContain('2026-10-08');
            expect(parseQuickAdd('Miete zahlen 10/8', undefined, now).detectedDate?.date).toContain('2026-10-08');
        });

        it('keeps a day-first locale day-first under the dmy setting', () => {
            configureDateFormatting({ language: 'fr', dateFormat: 'dmy' });
            const now = new Date('2026-08-04T10:00:00');
            expect(parseQuickAdd('Payer le loyer /due:10/8', undefined, now).props.dueDate).toContain('2026-08-10');
            expect(parseQuickAdd('Payer le loyer 10/8', undefined, now).detectedDate?.date).toContain('2026-08-10');
        });


        it('still drops the date-introducing word ahead of a numeric date', () => {
            const now = new Date('2026-08-04T10:00:00');
            const cases: Array<{ language: 'es' | 'fr' | 'pt' | 'it'; input: string; title: string }> = [
                { language: 'es', input: 'Llamar al dentista el 10/8', title: 'Llamar al dentista' },
                { language: 'fr', input: 'Payer le loyer le 10/8', title: 'Payer le loyer' },
                { language: 'pt', input: 'Pagar aluguel no dia 10/8', title: 'Pagar aluguel' },
                { language: 'it', input: 'Pagare affitto il 10/8', title: 'Pagare affitto' },
            ];
            for (const { language, input, title } of cases) {
                configureDateFormatting({ language });
                const result = parseQuickAdd(input, undefined, now);
                expect(result.detectedDate?.titleWithoutDate, input).toBe(title);
            }
        });

        it('reads a month-first locale day-first under the dmy setting', () => {
            configureDateFormatting({ language: 'it', dateFormat: 'dmy' });
            const now = new Date('2026-08-04T10:00:00');
            expect(parseQuickAdd('Pagare affitto /due:10/8', undefined, now).props.dueDate).toContain('2026-08-10');
            expect(parseQuickAdd('Pagare affitto 10/8', undefined, now).detectedDate?.date).toContain('2026-08-10');
        });

        it('still parses word-based locale phrases under either setting', () => {
            const now = new Date('2026-08-04T10:00:00');
            for (const dateFormat of ['mdy', 'dmy'] as const) {
                configureDateFormatting({ language: 'de', dateFormat });
                const bare = parseQuickAdd('Zahnarzt anrufen nächsten Freitag', undefined, now);
                expect(bare.detectedDate?.date, dateFormat).toContain('2026-08-14');
                configureDateFormatting({ language: 'fr', dateFormat });
                const command = parseQuickAddDateCommands('Payer le loyer /due:demain', now);
                expect(command.props.dueDate, dateFormat).toBe('2026-08-05');
            }
        });
    });

    describe('naturalLanguageDates toggle', () => {
        const now = new Date('2026-07-16T10:00:00Z');

        it('toggle on, preserveText off: bare phrase is detected (default behavior unchanged)', () => {
            const result = parseQuickAdd('Register for the race next week', undefined, now);

            expect(result.title).toBe('Register for the race next week');
            expect(result.props.dueDate).toBeUndefined();
            expect(result.detectedDate).toBeDefined();
            expect(result.detectedDate?.titleWithoutDate).toBe('Register for the race');
        });

        it('toggle off, preserveText off: bare phrase stays literal, no detected date', () => {
            const result = parseQuickAdd('Register for the race next week', undefined, now, undefined, {
                naturalLanguageDates: false,
            });

            expect(result.title).toBe('Register for the race next week');
            expect(result.props.dueDate).toBeUndefined();
            expect(result.detectedDate).toBeUndefined();
        });

        it('toggle off, preserveText on: bare phrase stays literal, no detected date', () => {
            const result = parseQuickAdd('Register for the race next week', undefined, now, undefined, {
                naturalLanguageDates: false,
                preserveText: true,
            });

            expect(result.title).toBe('Register for the race next week');
            expect(result.props.dueDate).toBeUndefined();
            expect(result.detectedDate).toBeUndefined();
        });

        it('toggle on, preserveText on: date is detected and applies, title stays as-typed (Reddit report: quick capture saved "do this jun 26 10am" verbatim with no date)', () => {
            const result = parseQuickAdd('Register for the race next week', undefined, now, undefined, {
                preserveText: true,
            });

            expect(result.title).toBe('Register for the race next week');
            expect(result.detectedDate).toBeDefined();


            expect(result.detectedDate?.titleWithoutDate).toBe('Register for the race next week');
        });

        it('preserveText on: explicit /due: still wins over detection', () => {
            const result = parseQuickAdd('Register next week /due:friday', undefined, now, undefined, {
                preserveText: true,
            });

            expect(result.props.dueDate).toBeDefined();
            expect(result.detectedDate).toBeUndefined();
        });

        it('toggle off: explicit /due:<natural language> still parses', () => {
            const result = parseQuickAdd('Register for the race /due:next week', undefined, now, undefined, {
                naturalLanguageDates: false,
            });

            expect(result.title).toBe('Register for the race');
            expect(result.props.dueDate).toBeDefined();
            expect(result.invalidDateCommands).toBeUndefined();
        });

        it('toggle off: explicit @context and #tag tokens still parse and strip', () => {
            const result = parseQuickAdd('Call mom @phone #family', undefined, now, undefined, {
                naturalLanguageDates: false,
            });

            expect(result.title).toBe('Call mom');
            expect(result.props.contexts).toEqual(['@phone']);
            expect(result.props.tags).toEqual(['#family']);
        });

        it('toggle off: a plain title with no dates or tokens is unaffected', () => {
            const result = parseQuickAdd('Buy milk', undefined, now, undefined, {
                naturalLanguageDates: false,
            });

            expect(result.title).toBe('Buy milk');
            expect(result.props.dueDate).toBeUndefined();
            expect(result.detectedDate).toBeUndefined();
        });

        it('unset naturalLanguageDates keeps current (on) behavior byte-for-byte', () => {
            const withUnset = parseQuickAdd('Register for the race next week', undefined, now);
            const withExplicitTrue = parseQuickAdd('Register for the race next week', undefined, now, undefined, {
                naturalLanguageDates: true,
            });

            expect(withUnset).toEqual(withExplicitTrue);
        });
    });

    it('matches project by title when provided', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const projects = [
            {
                id: 'p1',
                title: 'MyProject',
                status: 'active',
                color: '#000000',
                tagIds: [],
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
            },
        ];

        const result = parseQuickAdd('Write spec +MyProject', projects as any, now);
        expect(result.title).toBe('Write spec');
        expect(result.props.projectId).toBe('p1');
        expect(result.projectTitle).toBeUndefined();
    });

    it('does not match archived projects by title', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const projects = [{
            id: 'p1',
            title: 'OldProject',
            status: 'archived',
            color: '#000000',
            order: 0,
            tagIds: [],
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
        }];

        const result = parseQuickAdd('Write spec +OldProject', projects as any, now);
        expect(result.title).toBe('Write spec');
        expect(result.props.projectId).toBeUndefined();
        expect(result.projectTitle).toBe('OldProject');
    });

    it('captures project title when project is missing', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const projects = [
            {
                id: 'p1',
                title: 'Existing',
                status: 'active',
                color: '#000000',
                tagIds: [],
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
            },
        ];

        const result = parseQuickAdd('Draft outline +NewProject', projects as any, now);
        expect(result.title).toBe('Draft outline');
        expect(result.props.projectId).toBeUndefined();
        expect(result.projectTitle).toBe('NewProject');
    });

    it.each([
        ['+cafe1234', 'cafe1234'],
        ['+BD366867235451', 'BD366867235451'],
    ])('captures hex-looking %s as a new project title on an empty library', (token, projectTitle) => {
        const now = new Date('2025-01-01T10:00:00Z');
        for (const projects of [undefined, []]) {
            const result = parseQuickAdd(`Call back ${token}`, projects, now);
            expect(result.title).toBe('Call back');
            expect(result.props.projectId).toBeUndefined();
            expect(result.projectTitle).toBe(projectTitle);
        }
    });

    it.each(['!cafe1234', '/area:cafe1234'])('leaves hex-looking %s in the text on a library with no areas', (token) => {
        const now = new Date('2025-01-01T10:00:00Z');
        for (const areas of [undefined, []]) {
            const result = parseQuickAdd(`Call back ${token}`, undefined, now, areas);
            expect(result.props.areaId).toBeUndefined();
            expect(result.title).toBe(`Call back ${token}`);
        }
    });

    it('captures multi-word project titles', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const projects = [
            {
                id: 'p1',
                title: 'Project Name',
                status: 'active',
                color: '#000000',
                tagIds: [],
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
            },
        ];

        const result = parseQuickAdd('Plan roadmap +Project Name /next', projects as any, now);
        expect(result.title).toBe('Plan roadmap');
        expect(result.props.projectId).toBe('p1');
        expect(result.projectTitle).toBeUndefined();
    });

    it('matches area by name when provided', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const areas = [
            { id: 'a1', name: 'Work', color: '#111111', order: 0, createdAt: now.toISOString(), updatedAt: now.toISOString() },
            { id: 'a2', name: 'Personal', color: '#222222', order: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() },
        ];

        const result = parseQuickAdd('Draft report !Work /next', undefined, now, areas as any);
        expect(result.title).toBe('Draft report');
        expect(result.props.areaId).toBe('a1');

        const explicitResult = parseQuickAdd('Plan budget /area:Personal /next', undefined, now, areas as any);
        expect(explicitResult.title).toBe('Plan budget');
        expect(explicitResult.props.areaId).toBe('a2');
    });

    it('matches an existing multi-word project and keeps trailing words in the title', () => {
        const now = new Date('2026-07-03T10:00:00Z');
        const projects = [
            { id: 'p1', title: 'My Project', status: 'active', color: '#000000', tagIds: [], order: 0, createdAt: now.toISOString(), updatedAt: now.toISOString() },
            { id: 'p2', title: 'My Project Extended', status: 'active', color: '#000000', tagIds: [], order: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() },
        ];

        const trailing = parseQuickAdd('buy milk +My Project this week', projects as any, now);
        expect(trailing.props.projectId).toBe('p1');
        expect(trailing.projectTitle).toBeUndefined();
        expect(trailing.title).toContain('this week');

        const longest = parseQuickAdd('review +My Project Extended cleanup', projects as any, now);
        expect(longest.props.projectId).toBe('p2');
        expect(longest.title).toBe('review cleanup');

        const leading = parseQuickAdd('+My Project buy milk', projects as any, now);
        expect(leading.props.projectId).toBe('p1');
        expect(leading.title).toBe('buy milk');
    });

    it('matches an existing multi-word area and keeps trailing words in the title', () => {
        const now = new Date('2026-07-03T10:00:00Z');
        const areas = [
            { id: 'a1', name: 'Work', color: '#111111', order: 0, createdAt: now.toISOString(), updatedAt: now.toISOString() },
            { id: 'a2', name: 'Home Stuff', color: '#222222', order: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() },
        ];

        const single = parseQuickAdd('buy milk !Work call bob', undefined, now, areas as any);
        expect(single.props.areaId).toBe('a1');
        expect(single.title).toBe('buy milk call bob');

        const multi = parseQuickAdd('plan !Home Stuff shelf build', undefined, now, areas as any);
        expect(multi.props.areaId).toBe('a2');
        expect(multi.title).toBe('plan shelf build');
    });

    it('leaves an unmatched area token in the text instead of swallowing it', () => {
        const now = new Date('2026-07-03T10:00:00Z');
        const areas = [
            { id: 'a1', name: 'Work', color: '#111111', order: 0, createdAt: now.toISOString(), updatedAt: now.toISOString() },
        ];

        const result = parseQuickAdd('buy milk !Nowhere extra words', undefined, now, areas as any);
        expect(result.props.areaId).toBeUndefined();
        expect(result.title).toBe('buy milk !Nowhere extra words');
    });

    it('supports quoted project and area names for explicit delimiting', () => {
        const now = new Date('2026-07-03T10:00:00Z');
        const projects = [
            { id: 'p1', title: 'My Project', status: 'active', color: '#000000', tagIds: [], order: 0, createdAt: now.toISOString(), updatedAt: now.toISOString() },
        ];
        const areas = [
            { id: 'a2', name: 'Home Stuff', color: '#222222', order: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() },
        ];

        const createQuoted = parseQuickAdd('task +"Brand New Proj" more words', projects as any, now);
        expect(createQuoted.projectTitle).toBe('Brand New Proj');
        expect(createQuoted.title).toBe('task more words');

        const matchQuoted = parseQuickAdd('task +"My Project" more words', projects as any, now);
        expect(matchQuoted.props.projectId).toBe('p1');
        expect(matchQuoted.title).toBe('task more words');

        const areaQuoted = parseQuickAdd('task !"Home Stuff" more words', undefined, now, areas as any);
        expect(areaQuoted.props.areaId).toBe('a2');
        expect(areaQuoted.title).toBe('task more words');
    });

    it('parses a person token into assignedTo', () => {
        const now = new Date('2026-07-11T10:00:00Z');
        const result = parseQuickAdd('Ask %Jim for the budget /waiting', undefined, now);

        expect(result.title).toBe('Ask for the budget');
        expect(result.props.assignedTo).toBe('Jim');
        expect(result.props.status).toBe('waiting');
    });

    it('matches known multi-word people and keeps trailing words in the title', () => {
        const now = new Date('2026-07-11T10:00:00Z');
        const result = parseQuickAdd(
            'Follow up %Jim Smith about budget',
            undefined,
            now,
            undefined,
            { knownPeople: ['Jim Smith'] },
        );

        expect(result.props.assignedTo).toBe('Jim Smith');
        expect(result.title).toBe('Follow up about budget');
    });

    it('uses the canonical person name casing for known people', () => {
        const now = new Date('2026-07-11T10:00:00Z');
        const result = parseQuickAdd(
            'Ping %jim smith today',
            undefined,
            now,
            undefined,
            { knownPeople: ['Jim Smith'] },
        );

        expect(result.props.assignedTo).toBe('Jim Smith');
    });

    it('takes only the first word for unknown person names', () => {
        const now = new Date('2026-07-11T10:00:00Z');
        const result = parseQuickAdd('Ask %Jim Smith for report', undefined, now);

        expect(result.props.assignedTo).toBe('Jim');
        expect(result.title).toBe('Ask Smith for report');
    });

    it('parses European dot dates with a trailing dot or a year, day-first', () => {
        const now = new Date('2026-07-22T12:00:00');

        const trailingDot = parseQuickAdd('Pay rent 26.06.', undefined, now);
        expect(trailingDot.detectedDate?.date).toBe('2027-06-26');
        expect(trailingDot.detectedDate?.matchedText).toBe('26.06.');
        expect(trailingDot.detectedDate?.titleWithoutDate).toBe('Pay rent');

        const withYear = parseQuickAdd('Pay rent 26.06.2026', undefined, now);
        expect(withYear.detectedDate?.date).toBe('2026-06-26');

        const singleDigits = parseQuickAdd('Miete zahlen 1.7.', undefined, now);
        expect(singleDigits.detectedDate?.date).toBe('2027-07-01');

        const explicitCommand = parseQuickAdd('Task /due:26.06.', undefined, now);
        expect(explicitCommand.props.dueDate).toBe('2027-06-26');

        const withTime = parseQuickAdd('Pay rent 26.06. 18:00', undefined, now);
        expect(withTime.detectedDate?.date).toBe(new Date(2027, 5, 26, 18, 0, 0, 0).toISOString());
    });

    it('never reads version numbers or bare decimals as dot dates', () => {
        const now = new Date('2026-07-22T12:00:00');

        const version = parseQuickAdd('Upgrade to python 3.12', undefined, now);
        expect(version.detectedDate).toBeUndefined();
        expect(version.title).toBe('Upgrade to python 3.12');

        const bareDecimal = parseQuickAdd('Read chapter 26.06', undefined, now);
        expect(bareDecimal.detectedDate).toBeUndefined();

        const invalidMonth = parseQuickAdd('Ship build 26.13.', undefined, now);
        expect(invalidMonth.detectedDate).toBeUndefined();
    });

    it('accepts typographic and mixed quote styles around person names (#849 keyboard smart quotes)', () => {
        const now = new Date('2026-07-22T10:00:00Z');
        const variants = [
            'Task %"Jim Smith" /next',
            'Task %“Jim Smith” /next',
            'Task %“Jim Smith" /next',
            'Task %“Jim Smith“ /next',
            'Task %„Jim Smith" /next',
            "Task %'Jim Smith' /next",
            'Task %’Jim Smith’ /next',
            'Task %‘Jim Smith’ /next',
        ];
        for (const input of variants) {
            const result = parseQuickAdd(input, undefined, now);
            expect(result.props.assignedTo, input).toBe('Jim Smith');
            expect(result.title, input).toBe('Task');
            expect(result.props.status, input).toBe('next');
        }
    });

    it('accepts a closing-glyph opener after the marker (#1094 macOS smart quotes)', () => {


        const now = new Date('2026-08-27T10:00:00Z');
        for (const input of ['Do something %”my neighbor”', 'Do something %”my neighbor"']) {
            const result = parseQuickAdd(input, undefined, now);
            expect(result.props.assignedTo, input).toBe('my neighbor');
            expect(result.title, input).toBe('Do something');
        }
        const areas = [{ id: 'area-1', name: 'Deep Work' }];
        const area = parseQuickAdd('Task !”Deep Work”', undefined, now, areas as any);
        expect(area.props.areaId).toBe('area-1');
        expect(area.title).toBe('Task');
    });

    it('accepts curly quotes around @/# tokens (#1094)', () => {
        const now = new Date('2026-08-27T10:00:00Z');
        for (const input of ['Call @”deep work” #”home office”', 'Call @“deep work” #“home office”']) {
            const result = parseQuickAdd(input, undefined, now);
            expect(result.props.contexts, input).toEqual(['@deep work']);
            expect(result.props.tags, input).toEqual(['#home office']);
            expect(result.title, input).toBe('Call');
        }
    });

    it('supports quoted person names for explicit delimiting', () => {
        const now = new Date('2026-07-11T10:00:00Z');
        const result = parseQuickAdd('task %"Jane Doe" more words', undefined, now);

        expect(result.props.assignedTo).toBe('Jane Doe');
        expect(result.title).toBe('task more words');
    });

    it('supports macOS smart quotes around person names (#849)', () => {
        const now = new Date('2026-07-22T10:00:00Z');
        const result = parseQuickAdd('Task %“Jim Smith” /next', undefined, now);

        expect(result.title).toBe('Task');
        expect(result.props.assignedTo).toBe('Jim Smith');
        expect(result.props.status).toBe('next');
    });

    it('parses person tokens alongside contexts and tags', () => {
        const now = new Date('2026-07-11T10:00:00Z');
        const result = parseQuickAdd('Ask %Jim @phone #budget', undefined, now);

        expect(result.props.assignedTo).toBe('Jim');
        expect(result.props.contexts).toEqual(['@phone']);
        expect(result.props.tags).toEqual(['#budget']);
        expect(result.title).toBe('Ask');
    });

    it('escapes percent signs so they stay in the title', () => {
        const now = new Date('2026-07-11T10:00:00Z');
        const result = parseQuickAdd('Cut budget by \\%10', undefined, now);

        expect(result.props.assignedTo).toBeUndefined();
        expect(result.title).toBe('Cut budget by %10');
    });

    it('uses parsed area before fallback area when creating a project from quick add', () => {
        expect(getQuickAddProjectInitialProps({ areaId: 'parsed-area' }, 'fallback-area')).toEqual({ areaId: 'parsed-area' });
        expect(getQuickAddProjectInitialProps({}, 'fallback-area')).toEqual({ areaId: 'fallback-area' });
        expect(getQuickAddProjectInitialProps({})).toBeUndefined();
    });

    it('supports unicode tags and contexts', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const result = parseQuickAdd('计划 @工作 #项目 /next', undefined, now);

        expect(result.title).toBe('计划');
        expect(result.props.contexts).toEqual(['@工作']);
        expect(result.props.tags).toEqual(['#项目']);
        expect(result.props.status).toBe('next');
    });

    it('supports emoji-starting tags selected from quick add suggestions', () => {
        const now = new Date('2026-05-19T10:00:00Z');
        const areas = [
            { id: 'a1', name: 'Perso', color: '#111111', order: 0, createdAt: now.toISOString(), updatedAt: now.toISOString() },
        ];

        const result = parseQuickAdd(
            'Inscription to the competition !Perso #🐴 - Horse riding /next',
            undefined,
            now,
            areas as any,
        );

        expect(result.title).toBe('Inscription to the competition');
        expect(result.props.areaId).toBe('a1');
        expect(result.props.tags).toEqual(['#🐴 - Horse riding']);
        expect(result.props.status).toBe('next');
    });

    it('matches the longest existing multi-word tag from quick add tokens', () => {
        const now = new Date('2026-05-19T10:00:00Z');
        const result = parseQuickAdd(
            'Buy headset #home office',
            undefined,
            now,
            undefined,
            { knownTags: ['#home', '#home office'] },
        );

        expect(result.title).toBe('Buy headset');
        expect(result.props.tags).toEqual(['#home office']);
    });

    it('leaves trailing words in the title after a matched multi-word tag', () => {
        const now = new Date('2026-05-19T10:00:00Z');
        const result = parseQuickAdd(
            'Buy headset #home office supplies',
            undefined,
            now,
            undefined,
            { knownTags: ['#home office'] },
        );

        expect(result.title).toBe('Buy headset supplies');
        expect(result.props.tags).toEqual(['#home office']);
    });

    it('supports quoted multi-word tags without known tag lookup', () => {
        const result = parseQuickAdd('Buy headset #"home office"');

        expect(result.title).toBe('Buy headset');
        expect(result.props.tags).toEqual(['#home office']);
    });

    it('keeps unknown unquoted multi-word tags single-word to avoid guessing', () => {
        const result = parseQuickAdd('Buy headset #home office');

        expect(result.title).toBe('Buy headset office');
        expect(result.props.tags).toEqual(['#home']);
    });

    it('keeps simple single-word tags from consuming following title text', () => {
        const now = new Date('2026-05-19T10:00:00Z');
        const result = parseQuickAdd('Email #project stakeholders /next', undefined, now);

        expect(result.title).toBe('Email stakeholders');
        expect(result.props.tags).toEqual(['#project']);
        expect(result.props.status).toBe('next');
    });

    it('preserveText still drops the tokens it applied, whatever the cleanup setting says', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const input = 'Call mom @phone #family /due:tomorrow';
        const result = parseQuickAdd(input, undefined, now, undefined, { preserveText: true });


        expect(result.title).toBe('Call mom');
        expect(result.props.contexts).toEqual(['@phone']);
        expect(result.props.tags).toEqual(['#family']);
        expect(result.props.dueDate).toBeTruthy();
    });

    it('leaves a pasted URL untouched while a trailing date still applies', () => {


        const now = new Date('2025-01-01T10:00:00Z');
        const input = 'Read https://en.wikipedia.org/wiki/Foo_(bar) tomorrow';
        const result = parseQuickAdd(input, undefined, now, undefined, { preserveText: true });

        expect(result.title).toBe(input);
        expect(result.detectedDate?.matchedText).toBe('tomorrow');
        expect(result.detectedDate?.titleWithoutDate).toBe(input);
        expect(result.props.dueDate).toBeUndefined();
    });

    describe('applied tokens leave the title whatever quickAddAutoClean says', () => {
        const now = new Date('2025-01-01T10:00:00Z');

        it('drops /next with cleanup off and on alike', () => {
            for (const preserveText of [true, false]) {
                const result = parseQuickAdd('Appeler maman /next', undefined, now, undefined, { preserveText });
                expect(result.title).toBe('Appeler maman');
                expect(result.props.status).toBe('next');
            }
        });

        it('drops several commands from the middle and end of a sentence', () => {
            const result = parseQuickAdd(
                'Call the plumber @phone about the leak /waiting /due:tomorrow',
                undefined,
                now,
                undefined,
                { preserveText: true },
            );
            expect(result.title).toBe('Call the plumber about the leak');
            expect(result.props.contexts).toEqual(['@phone']);
            expect(result.props.status).toBe('waiting');
            expect(result.props.dueDate).toBeTruthy();
        });

        it('leaves slash text it does not recognise alone', () => {
            const result = parseQuickAdd('Read the TCP/IP chapter /someday-maybe', undefined, now, undefined, {
                preserveText: true,
            });
            expect(result.title).toBe('Read the TCP/IP chapter /someday-maybe');
            expect(result.props.status).toBeUndefined();
        });

        it('leaves a slash-prefixed path inside a URL alone', () => {


            const result = parseQuickAdd(
                'Read https://example.com/next and https://example.com/area:5',
                undefined,
                now,
                undefined,
                { preserveText: true },
            );
            expect(result.title).toBe('Read https://example.com/next and https://example.com/area:5');
            expect(result.props.status).toBeUndefined();
        });

        it('keeps a prose date in the title with cleanup off and removes it with cleanup on', () => {
            const input = 'Book the dentist tomorrow';
            const preserved = parseQuickAdd(input, undefined, now, undefined, { preserveText: true });
            expect(preserved.title).toBe(input);
            expect(preserved.detectedDate?.titleWithoutDate).toBe(input);

            const cleaned = parseQuickAdd(input, undefined, now, undefined, { preserveText: false });
            expect(cleaned.detectedDate?.titleWithoutDate).toBe('Book the dentist');
        });
    });

    it('default mode still strips recognized tokens (preserve is opt-in)', () => {
        const result = parseQuickAdd('Buy milk #grocery', undefined, undefined, undefined, {
            knownTags: ['#grocery'],
        });

        expect(result.title).toBe('Buy milk');
        expect(result.props.tags).toEqual(['#grocery']);
    });

    it('parseQuickAddDateCommands preserves the title when requested (#742)', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const stripped = parseQuickAddDateCommands('Submit report /due:tomorrow', now);
        expect(stripped.title).toBe('Submit report');
        expect(stripped.props.dueDate).toBeTruthy();


        const preserved = parseQuickAddDateCommands('Submit report /due:tomorrow', now, { preserveText: true });
        expect(preserved.title).toBe('Submit report');
        expect(preserved.props.dueDate).toBeTruthy();
    });

    describe('parseProjectNextActionInput (#859)', () => {
        const now = new Date('2025-01-01T10:00:00Z');
        const projects = [
            {
                id: 'p1',
                title: 'MyProject',
                status: 'active',
                color: '#000000',
                tagIds: [],
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
            },
            {
                id: 'p2',
                title: 'OtherProject',
                status: 'active',
                color: '#000000',
                tagIds: [],
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
            },
        ] as any;

        it('defaults to a next action in the prompt project and section', () => {
            const result = parseProjectNextActionInput('Draft the report', {
                projectId: 'p1',
                sectionId: 's1',
                projects,
                now,
            });
            expect(result.title).toBe('Draft the report');
            expect(result.props).toEqual({ status: 'next', projectId: 'p1', sectionId: 's1' });
        });

        it('a /waiting token creates the task as waiting-for directly', () => {
            const result = parseProjectNextActionInput('Chase reply /waiting %Bob', {
                projectId: 'p1',
                projects,
                now,
            });
            expect(result.title).toBe('Chase reply');
            expect(result.props.status).toBe('waiting');
            expect(result.props.assignedTo).toBe('Bob');
            expect(result.props.projectId).toBe('p1');
        });

        it('an explicit Inbox choice keeps the prompt project and section for clarification', () => {
            const result = parseProjectNextActionInput('Clarify the follow-up /inbox', {
                projectId: 'p1', sectionId: 's1', projects, now,
            });
            expect(result.title).toBe('Clarify the follow-up');
            expect(result.props).toEqual({ status: 'inbox', projectId: 'p1', sectionId: 's1' });
        });

        it('context and date tokens apply like in the quick-add box', () => {
            const result = parseProjectNextActionInput('Call plumber @phone /due:2025-01-05', {
                projectId: 'p1',
                sectionId: 's1',
                projects,
                now,
            });
            expect(result.props.contexts).toEqual(['@phone']);
            expect(result.props.dueDate).toContain('2025-01-05');
            expect(result.props.status).toBe('next');
        });

        it('an existing +project token retargets and drops the prompt section', () => {
            const result = parseProjectNextActionInput('Hand off notes +OtherProject', {
                projectId: 'p1',
                sectionId: 's1',
                projects,
                now,
            });
            expect(result.props.projectId).toBe('p2');
            expect(result.props.sectionId).toBeUndefined();
        });

        it('an unknown +project name stays in the title and never creates a project', () => {
            const result = parseProjectNextActionInput('Plan trip +Vacations', {
                projectId: 'p1',
                projects,
                now,
            });
            expect(result.title).toBe('Plan trip +Vacations');
            expect(result.props.projectId).toBe('p1');
        });

        it('preserve-text mode still consumes the tokens it applied', () => {
            const result = parseProjectNextActionInput('Chase reply /waiting', {
                projectId: 'p1',
                projects,
                now,
                parseOptions: { preserveText: true },
            });
            expect(result.title).toBe('Chase reply');
            expect(result.props.status).toBe('waiting');
        });

        it('reports invalid date commands so prompts can warn instead of silently dropping them', () => {
            const result = parseProjectNextActionInput('Call plumber /due:notadate', {
                projectId: 'p1',
                projects,
                now,
            });
            expect(result.invalidDateCommands).toEqual(['/due:notadate']);
        });

        it('reports no invalid date commands for valid input', () => {
            const result = parseProjectNextActionInput('Call plumber /due:2025-01-05', {
                projectId: 'p1',
                projects,
                now,
            });
            expect(result.invalidDateCommands).toBeUndefined();
        });
    });

    describe('buildQuickAddParseOptions', () => {
        it('parses unused saved multiword contexts and tags through the shared options builder', () => {
            const at = '2026-10-20T12:00:00.000Z';
            const options = buildQuickAddParseOptions({ quickAddAutoClean: true,
                taxonomy: { contexts: [{ token: '@Seasonal Planning', rev: 1, revBy: 'device', updatedAt: at }],
                    tags: [{ token: '#Deep Work', rev: 1, revBy: 'device', updatedAt: at }] } });
            const parsed = parseQuickAdd('Plan @Seasonal Planning #Deep Work', undefined, new Date(at), undefined, options);
            expect(parsed.props.contexts).toEqual(['@Seasonal Planning']);
            expect(parsed.props.tags).toEqual(['#Deep Work']);
            expect(parsed.title).toBe('Plan');
        });
        const task = (props: Partial<Task>): Task => ({
            id: 't1',
            title: 'T',
            status: 'inbox',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
            ...props,
        } as Task);

        const person = (name: string): Person => ({
            id: `person-${name}`,
            name,
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-01T00:00:00.000Z',
        } as Person);

        it('collects contexts, tags and people from the store snapshot', () => {
            const options = buildQuickAddParseOptions(
                { quickAddAutoClean: true, gtd: { defaultScheduleTime: '9:00' } },
                {
                    tasks: [task({ contexts: ['@office'], tags: ['#deep'], assignedTo: 'Ada Byron' })],
                    people: [person('Jim Smith')],
                },
            );

            expect(options.knownContexts).toEqual(['@office']);
            expect(options.knownTags).toEqual(['#deep']);
            expect(options.knownPeople).toEqual(['Jim Smith', 'Ada Byron']);
            expect(options.defaultScheduleTime).toBe('09:00');
            expect(options.preserveText).toBe(false);
            expect(options.naturalLanguageDates).toBe(true);
        });

        it('recognizes contexts retained on done and archived tasks, but not deleted tasks', () => {
            const active = task({ id: 'active', status: 'next', contexts: ['@active-only'] });
            const done = task({ id: 'done', status: 'done', contexts: ['@done-only'] });
            const archived = task({ id: 'archived', status: 'archived', contexts: ['@archived-only'] });
            const bare = task({ id: 'bare', status: 'archived', contexts: ['Seasonal Planning'] });
            const deleted = task({ id: 'deleted', deletedAt: '2026-07-02T00:00:00.000Z', contexts: ['@deleted-only'] });
            const options = buildQuickAddParseOptions({}, {
                tasks: [active, done],
                _allTasks: [active, done, archived, bare, deleted],
            });

            expect(options.knownContexts).toEqual(['@active-only', '@archived-only', '@done-only', '@Seasonal Planning']);
            expect(parseQuickAdd('Plan @Seasonal Planning', undefined, undefined, undefined, options).props.contexts)
                .toEqual(['@Seasonal Planning']);
        });

        it('keeps preserve-text on and natural-language dates off when settings say so', () => {
            const options = buildQuickAddParseOptions({ gtd: { naturalLanguageDates: false } });

            expect(options.preserveText).toBe(true);
            expect(options.naturalLanguageDates).toBe(false);
            expect(options.defaultScheduleTime).toBeUndefined();
            expect(options.knownPeople).toEqual([]);
        });


        it('resolves a multi-word known person, which a bag missing knownPeople cannot', () => {
            const source = { tasks: [], people: [person('Jim Smith')] };
            const now = new Date('2026-07-11T10:00:00Z');
            const input = 'Follow up %Jim Smith about budget';

            const withPeople = parseQuickAdd(input, undefined, now, undefined, buildQuickAddParseOptions({}, source));
            expect(withPeople.props.assignedTo).toBe('Jim Smith');
            expect(withPeople.title).toBe('Follow up about budget');

            const withoutPeople = parseQuickAdd(input, undefined, now, undefined, {
                ...buildQuickAddParseOptions({}, source),
                knownPeople: undefined,
            });
            expect(withoutPeople.props.assignedTo).toBe('Jim');
        });
    });
});

describe('parseProcessInboxTitleInput', () => {
    const projects = [{ id: 'p1', title: 'Vacation', status: 'active' } as Project];
    const areas = [{ id: 'a1', name: 'Work' } as Area];

    it('reads the same grammar the capture box does (#1088)', () => {
        const parsed = parseProcessInboxTitleInput('Call Alice @phone #urgent !Work +Vacation %Bob /energy:low', {
            projects,
            areas,
            parseOptions: { knownPeople: ['Bob'] },
        });
        expect(parsed.title).toBe('Call Alice');
        expect(parsed.props).toMatchObject({
            contexts: ['@phone'],
            tags: ['#urgent'],
            areaId: 'a1',
            projectId: 'p1',
            assignedTo: 'Bob',
            energyLevel: 'low',
        });
    });

    it('drops a status token so the clarify decision keeps the destination', () => {
        const parsed = parseProcessInboxTitleInput('Ask Bob /waiting @phone', { projects, areas });
        expect(parsed.props.status).toBeUndefined();
        expect(parsed.props.contexts).toEqual(['@phone']);
        expect(parsed.title).toBe('Ask Bob');
    });

    it('drops /reference too, so clarifying still owns the destination (#1093)', () => {
        const parsed = parseProcessInboxTitleInput('Grammar sheet /reference @desk', { projects, areas });
        expect(parsed.props.status).toBeUndefined();
        expect(parsed.props.contexts).toEqual(['@desk']);
        expect(parsed.title).toBe('Grammar sheet');
    });

    it('never creates a project: an unknown +Name goes back into the title', () => {
        const parsed = parseProcessInboxTitleInput('Book hotel +"Summer Trip"', { projects, areas });
        expect(parsed.props.projectId).toBeUndefined();
        expect(parsed.title).toBe('Book hotel +"Summer Trip"');
    });

    it('still parses the date commands it already supported (#370)', () => {
        const parsed = parseProcessInboxTitleInput('Submit paper /due:2026-09-01', { projects, areas });
        expect(parsed.props.dueDate).toContain('2026-09-01');
        expect(parsed.title).toBe('Submit paper');
    });
});


describe('explicit quick-add estimates (#1358)', () => {
    it.each([
        ['/estimate:15m', '15min'],
        ['/estimate:45m', 'custom:45'],
        ['/estimate:1h30m', 'custom:90'],
        ['/duration:1h30m', 'custom:90'],
        ['/ESTIMATE:2h', '2hr'],
    ])('parses %s without rounding custom estimates', (token, estimate) => {
        for (const preserveText of [false, true]) {
            const parsed = parseQuickAdd(`Write report ${token} /next`, undefined, undefined, undefined, { preserveText });
            expect(parsed.title).toBe('Write report');
            expect(parsed.props.timeEstimate).toBe(estimate);
            expect(parsed.props.status).toBe('next');
        }
    });

    it.each([
        ['/estimate:45mx', '/estimate:45m', 'custom:45'],
        ['/duration:1h30mx', '/duration:1h30m', 'custom:90'],
    ])('removes only the valid occurrence after an invalid prefix: %s', (invalid, valid, estimate) => {
        for (const preserveText of [false, true]) {
            const parsed = parseQuickAdd(`Task ${invalid} ${valid}`, undefined, undefined, undefined, { preserveText });
            expect(parsed.title).toBe(`Task ${invalid}`);
            expect(parsed.props.timeEstimate).toBe(estimate);
        }
    });

    it.each(['/estimate:', '/estimate:nope', '/duration:later', '/estimate:1h30mx', '/estimate:45m/unknown', String.raw`\/estimate:45m`, '45m', 'takes 1h30m', 'https://example.com/estimate:45m'])
    ('leaves invalid, escaped and ordinary text visible: %s', (text) => {
        const parsed = parseQuickAdd(`Write report ${text}`, undefined, undefined, undefined, { naturalLanguageDates: false });
        expect(parsed.title).toBe(`Write report ${text.replace(/^\\/, '')}`);
        expect(parsed.props.timeEstimate).toBeUndefined();
    });

    it.each(['/estimate:tomorrow', '/duration:next week', '/estimate:5m-invalid'])
    ('keeps invalid duration text out of natural date detection: %s', (token) => {
        const parsed = parseQuickAdd(`Write report ${token}`, undefined, new Date(2026, 9, 11, 9));
        expect(parsed.title).toBe(`Write report ${token}`);
        expect(parsed.props.timeEstimate).toBeUndefined();
        expect(parsed.detectedDate).toBeUndefined();
    });

    it('keeps notes and dates separate from an estimate in either order', () => {
        const now = new Date(2026, 9, 11, 9);
        for (const input of [
            'Write report /due:tomorrow /estimate:45m /note:Use draft',
            'Write report /note:Use draft /duration:1h30m /due:tomorrow',
        ]) {
            const parsed = parseQuickAdd(input, undefined, now);
            expect(parsed.title).toBe('Write report');
            expect(parsed.props.description).toBe('Use draft');
            expect(parsed.props.dueDate).toBeTruthy();
            expect(parsed.props.timeEstimate).toBe(input.includes('45m') ? 'custom:45' : 'custom:90');
        }
    });

    it('leaves the estimate syntax in the title while Time estimates is off', () => {
        const options = buildQuickAddParseOptions({ features: { timeEstimates: false } });
        expect(options.parseTimeEstimate).toBe(false);
        for (const token of ['/estimate:45m', '/duration:1h30m']) {
            const parsed = parseQuickAdd(`Write report ${token} /next`, undefined, undefined, undefined, options);
            expect(parsed.title).toBe(`Write report ${token}`);
            expect(parsed.props.timeEstimate).toBeUndefined();
            expect(parsed.props.status).toBe('next');
        }
    });

    it('still parses the estimate syntax while Time estimates is on or unset', () => {
        expect(buildQuickAddParseOptions({ features: { timeEstimates: true } }).parseTimeEstimate).toBe(true);
        expect(buildQuickAddParseOptions({}).parseTimeEstimate).toBe(true);
        const parsed = parseQuickAdd('Write report /estimate:45m', undefined, undefined, undefined, buildQuickAddParseOptions({}));
        expect(parsed.props.timeEstimate).toBe('custom:45');
    });
});
