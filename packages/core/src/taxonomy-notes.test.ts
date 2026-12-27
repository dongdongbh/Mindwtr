import { expect, it } from 'vitest';
import { mergeSettingsForSync } from './sync-merge-settings';
import { moveTaxonomyNote, setTaxonomyNote } from './taxonomy-notes';

it('preserves both descriptions on merge and keeps removed notes cleared after sync', () => {
    const first = setTaxonomyNote(undefined, '#Home', 'House');
    const settings = { taxonomyNotes: setTaxonomyNote(first, '#Desk', 'Office') };
    const moved = moveTaxonomyNote(settings, 'tag', '#Home', '#Desk');
    const synced = mergeSettingsForSync(settings, moved);
    expect(synced.taxonomyNotes?.['#desk'].text).toBe('House\n\nOffice');
    expect(synced.taxonomyNotes?.['#home'].text).toBe('');
    expect(mergeSettingsForSync(moved, settings).taxonomyNotes).toEqual(synced.taxonomyNotes);
});

it('merges simultaneous context edits in either direction', () => {
    const left = { taxonomyNotes: setTaxonomyNote(undefined, '@Home', 'One') };
    const right = { taxonomyNotes: setTaxonomyNote(undefined, '@home', 'Two') };
    const merged = mergeSettingsForSync(left, right);
    expect(merged.taxonomyNotes?.['@home'].text).toBe('One\n\nTwo');
    expect(mergeSettingsForSync(right, left).taxonomyNotes).toEqual(merged.taxonomyNotes);
    expect(moveTaxonomyNote(merged, 'context', '@home', null).taxonomyNotes?.['@home'].text).toBe('');
});
