import {
  Dropdown,
  DropdownDivider,
  DropdownActions,
  DropdownClear,
  DropdownClose,
} from '../ui/Dropdown';
import { Checkbox } from '../ui/Checkbox';
import { useFilterStore } from '../../stores/filterStore';
import { useLabelStore } from '../../stores/labelStore';

/**
 * Modelled on `LoopTypeDropdown` rather than `FacetDropdown`: a label is not
 * one of the facet columns, so there are no counts to show without adding a
 * tenth branch to the facet query for something the user already named.
 */
export function LabelDropdown() {
  const labels = useLabelStore((s) => s.labels);
  const selected = useFilterStore((s) => s.filters.tags);
  const toggleTag = useFilterStore((s) => s.toggleTag);
  const clearTags = useFilterStore((s) => s.clearTags);

  if (labels.length === 0) return null;

  const isActive = selected.length > 0;
  const label =
    selected.length === 0
      ? 'Labels'
      : selected.length === 1
        ? selected[0]
        : `Labels · ${selected.length}`;

  return (
    <Dropdown label={label} active={isActive} minWidth={230}>
      {(close) => (
        <>
          <div className="py-1">
            {labels.map((l) => {
              const active = selected.includes(l.name);
              return (
                // A row is a <label>, not a <button>: the same shape every
                // other facet dropdown uses, so one click on any part of the
                // row reaches the checkbox exactly once.
                <label
                  key={l.name}
                  className={`flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-sm transition-colors ${
                    active
                      ? 'text-stack-fire'
                      : 'text-gray-300 hover:bg-gray-800 hover:text-stack-white'
                  }`}
                >
                  <Checkbox
                    checked={active}
                    onChange={() => toggleTag(l.name)}
                    aria-label={l.name}
                  />
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: l.color }}
                  />
                  <span className="flex-1 truncate text-left">{l.name}</span>
                </label>
              );
            })}
          </div>

          <DropdownDivider />
          <DropdownActions>
            {isActive ? <DropdownClear onClick={clearTags} /> : <span />}
            <DropdownClose onClick={close} />
          </DropdownActions>
        </>
      )}
    </Dropdown>
  );
}
