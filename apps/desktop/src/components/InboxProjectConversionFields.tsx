import { useId, type ReactNode } from 'react';
import { FolderOpen, ListChecks } from 'lucide-react';
import { safeParseDate, type Area } from '@mindwtr/core';

import { cn } from '../lib/utils';
import { useNativeDateInputLocale } from '../hooks/use-native-date-input-locale';
import { InboxNextActionDrafts } from './InboxNextActionDrafts';
import { AreaSelector } from './ui/AreaSelector';
import { DateField } from './ui/DateField';

type Props = {
    t: (key: string) => string;
    showAreaField: boolean;
    areas: Area[];
    areaId: string | null;
    setAreaId: (value: string | null) => void;
    projectDueDate: string;
    setProjectDueDate: (value: string) => void;
    nextActionDraft: string;
    setNextActionDraft: (value: string) => void;
    extraActionDrafts: string[];
    setExtraActionDrafts: (value: string[]) => void;
    hasChecklist: boolean;
    fieldClassName: string;
    projectNameField?: ReactNode;
    children?: ReactNode;
};

const groupClassName = 'space-y-3 rounded-lg border border-border p-3';
const headingClassName = 'flex items-center gap-1.5 text-xs font-semibold text-foreground';
const labelClassName = 'text-[11px] text-muted-foreground font-medium';

export function InboxProjectConversionFields({
    t,
    showAreaField,
    areas,
    areaId,
    setAreaId,
    projectDueDate,
    setProjectDueDate,
    nextActionDraft,
    setNextActionDraft,
    extraActionDrafts,
    setExtraActionDrafts,
    hasChecklist,
    fieldClassName,
    projectNameField,
    children,
}: Props) {
    const { nativeDateInputLocale, dateFormatSetting } = useNativeDateInputLocale();
    const fieldId = useId();
    return (
        <div className="space-y-3">
            <section aria-labelledby={`${fieldId}-project`} className={groupClassName}>
                <h4 id={`${fieldId}-project`} className={headingClassName}>
                    <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                    {t('taskEdit.projectLabel')}
                </h4>
                {projectNameField}
                <div className="grid gap-3 md:grid-cols-2">
                    {showAreaField ? (
                        <div className="space-y-1">
                            <label htmlFor={`${fieldId}-area`} className={labelClassName}>{t('taskEdit.areaLabel')}</label>
                            <AreaSelector
                                controlId={`${fieldId}-area`}
                                areas={areas}
                                value={areaId ?? ''}
                                onChange={(value) => setAreaId(value || null)}
                                placeholder={t('projects.noArea')}
                                noAreaLabel={t('projects.noArea')}
                                searchPlaceholder={t('areas.search')}
                                noMatchesLabel={t('common.noMatches')}
                                controlClassName="rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-primary/40 focus:outline-none"
                                menuClassName="text-sm"
                            />
                        </div>
                    ) : null}
                    <div className="space-y-1">
                        <label htmlFor={`${fieldId}-due`} className={labelClassName}>{t('taskEdit.dueDateLabel')}</label>
                        <DateField
                            t={t}
                            dateInputId={`${fieldId}-due`}
                            dateAriaLabel={`${t('taskEdit.projectLabel')}: ${t('taskEdit.dueDateLabel')}`}
                            dateValue={projectDueDate}
                            selectedDate={safeParseDate(projectDueDate)}
                            dateFormatSetting={dateFormatSetting}
                            nativeDateInputLocale={nativeDateInputLocale}
                            dateInputClassName={cn('border border-border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-primary/40 focus:outline-none', fieldClassName)}
                            className="max-w-none"
                            hasValue={Boolean(projectDueDate)}
                            onDateChange={setProjectDueDate}
                            onClear={() => setProjectDueDate('')}
                        />
                    </div>
                </div>
                <p className="text-xs text-muted-foreground">{t('process.projectConversionHint')}</p>
            </section>
            <section aria-labelledby={`${fieldId}-actions`} className={groupClassName}>
                <h4 id={`${fieldId}-actions`} className={headingClassName}>
                    <ListChecks className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                    {t('process.nextAction')}
                </h4>
                <InboxNextActionDrafts
                    t={t}
                    nextActionDraft={nextActionDraft}
                    setNextActionDraft={setNextActionDraft}
                    extraActionDrafts={extraActionDrafts}
                    setExtraActionDrafts={setExtraActionDrafts}
                    hideLabel
                    inputClassName={cn('focus:ring-primary/40 focus:outline-none', fieldClassName)}
                />
                {hasChecklist ? <p className="text-xs text-muted-foreground">{t('process.checklistBecomesActions')}</p> : null}
                {children}
            </section>
        </div>
    );
}
