import { useEffect, useRef, useState } from 'react';
import { apiJson } from '../lib/api';
import { formatCents } from '../lib/format';

export interface MenuItemPatch {
  id: string;
  name: string;
  category: string | null;
  price_cents: number;
  cost_cents: number | null;
  source: string | null;
}

interface Props {
  item: MenuItemPatch;
  onClose: () => void;
  onSaved: (updated: MenuItemPatch) => void;
}

/** Sources whose syncs overwrite an item's name and category. */
const SYNCED_FROM: Record<string, string> = { square: 'Square', doordash: 'DoorDash' };

/**
 * Converts a user-facing dollar string to integer cents.
 * Returns { cents, error } — error is a message string when validation fails.
 * Empty string → cents === null (clear cost).
 */
function parseDollars(raw: string): { cents: number | null; error: string | null } {
  // Strip a leading currency symbol and thousands separators so both "4.25"
  // and "$4.25" (and "$1,500.00") are accepted, per spec.
  const trimmed = raw.trim().replace(/^\$/, '').replace(/,/g, '').trim();
  if (trimmed === '') return { cents: null, error: null };

  // Allow an optional leading sign so negatives parse and hit the dedicated
  // "zero or greater" message; reject any other non-numeric text and more than
  // two decimal places (sub-cent values).
  if (!/^-?\d*\.?\d{0,2}$/.test(trimmed) || trimmed === '.' || trimmed === '-') {
    return { cents: null, error: 'Enter a valid amount.' };
  }

  const dollars = parseFloat(trimmed);
  if (!Number.isFinite(dollars)) {
    return { cents: null, error: 'Enter a valid amount.' };
  }
  if (dollars < 0) {
    return { cents: null, error: 'Cost must be zero or greater.' };
  }
  if (dollars > 1_000_000) {
    return { cents: null, error: 'Cost cannot exceed $1,000,000.' };
  }

  // Two-decimal cap above keeps this multiplication exact for valid input;
  // round to defend against binary float drift (e.g. 4.25 * 100).
  const cents = Math.round(dollars * 100);
  return { cents, error: null };
}

/**
 * Integer cents as the bare "12.50" an <input> holds. Deliberately not
 * formatCents: the field must not contain "$" or thousands separators.
 */
function centsToInputValue(cents: number | null): string {
  if (cents === null) return '';
  return (cents / 100).toFixed(2);
}

const EditMenuItemModal = ({ item, onClose, onSaved }: Props) => {
  const syncedFrom = SYNCED_FROM[item.source ?? ''];

  const [name, setName] = useState(item.name);
  const [category, setCategory] = useState(item.category ?? '');
  const [costInput, setCostInput] = useState(centsToInputValue(item.cost_cents));

  const [costError, setCostError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [saving, onClose]);

  // Focus the first editable input on mount
  const nameRef = useRef<HTMLInputElement>(null);
  const costRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    (nameRef.current ?? costRef.current)?.focus();
  }, []);

  // Abort an in-flight save if the modal unmounts mid-request
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget && !saving) onClose();
  };

  const handleSave = async () => {
    // Client-side validation
    let valid = true;

    if (!syncedFrom && name.trim() === '') {
      setNameError('Name is required.');
      valid = false;
    } else {
      setNameError(null);
    }

    const { cents, error: costParseError } = parseDollars(costInput);
    if (costParseError) {
      setCostError(costParseError);
      valid = false;
    } else {
      setCostError(null);
    }

    if (!valid) return;

    // Send only the fields that changed. A synced name can hold stray spaces,
    // so trimming it would look like an edit, and the server refuses those.
    const patch: { name?: string; category?: string | null; cost_cents?: number | null } = {};
    if (!syncedFrom) {
      if (name.trim() !== item.name) patch.name = name.trim();
      const normalizedCategory = category.trim() === '' ? null : category.trim();
      if (normalizedCategory !== item.category) patch.category = normalizedCategory;
    }
    if (cents !== item.cost_cents) patch.cost_cents = cents;

    // Nothing changed — just close
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    setServerError(null);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const saved = await apiJson<MenuItemPatch>(
        `/api/menu-items/${item.id}`,
        {
          method: 'PATCH',
          signal: controller.signal,
          body: JSON.stringify(patch),
        }
      );

      onSaved(saved);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setServerError(err instanceof Error ? err.message : 'Save failed. Please try again.');
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  };

  return (
    /* Backdrop */
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-navy-900/40"
      onClick={handleBackdropClick}
    >
      {/* Dialog */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-item-title"
        className="bg-surface rounded-xl shadow-shot w-full max-w-md mx-4 p-6 space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="edit-item-title" className="text-lg font-semibold text-ink">
          Edit Menu Item
        </h2>

        {syncedFrom ? (
          <div>
            <p className="block text-sm font-medium text-ink-2">Name and category</p>
            <div className="mt-1 px-3 py-2 bg-canvas border border-line rounded-md text-sm">
              <p className="text-ink">{item.name}</p>
              <p className="text-ink-2">{item.category ?? 'No category'}</p>
            </div>
            <p className="mt-1 text-xs text-ink-3">
              These come from {syncedFrom}. Change them there and they update on the next sync.
            </p>
          </div>
        ) : (
          <>
            {/* Name */}
            <div>
              <label htmlFor="edit-name" className="block text-sm font-medium text-ink-2">
                Name
              </label>
              <input
                ref={nameRef}
                id="edit-name"
                type="text"
                value={name}
                disabled={saving}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 block w-full px-3 py-2 border border-line rounded-md text-sm focus:ring-navy-500 focus:border-navy-500 disabled:opacity-50"
              />
              {nameError && <p className="mt-1 text-xs text-neg">{nameError}</p>}
            </div>

            {/* Category */}
            <div>
              <label htmlFor="edit-category" className="block text-sm font-medium text-ink-2">
                Category
              </label>
              <input
                id="edit-category"
                type="text"
                value={category}
                disabled={saving}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="e.g. Appetizers"
                className="mt-1 block w-full px-3 py-2 border border-line rounded-md text-sm focus:ring-navy-500 focus:border-navy-500 disabled:opacity-50"
              />
            </div>
          </>
        )}

        {/* Price (read-only — shown for context while entering cost) */}
        <div>
          <label className="block text-sm font-medium text-ink-2">Price</label>
          <p className="mt-1 px-3 py-2 bg-canvas border border-line rounded-md text-sm text-ink-2">
            {formatCents(item.price_cents)}
          </p>
        </div>

        {/* Cost */}
        <div>
          <label htmlFor="edit-cost" className="block text-sm font-medium text-ink-2">
            Cost
          </label>
          <div className="mt-1 relative">
            <span className="absolute inset-y-0 left-3 flex items-center text-sm text-ink-3 pointer-events-none">
              $
            </span>
            <input
              ref={costRef}
              id="edit-cost"
              type="text"
              inputMode="decimal"
              value={costInput}
              disabled={saving}
              onChange={(e) => setCostInput(e.target.value)}
              placeholder="0.00"
              className="block w-full pl-7 pr-3 py-2 border border-line rounded-md text-sm focus:ring-navy-500 focus:border-navy-500 disabled:opacity-50"
            />
          </div>
          <p className="mt-1 text-xs text-ink-3">Leave blank to mark cost as unknown.</p>
          {costError && <p className="mt-1 text-xs text-neg">{costError}</p>}
        </div>

        {/* Server error */}
        {serverError && (
          <div className="rounded-md bg-neg-bg border border-neg/30 px-3 py-2 text-sm text-neg">
            {serverError}
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center justify-end gap-3 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 bg-white border border-line text-sm font-medium rounded-md text-ink-2 hover:bg-canvas disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 bg-navy-700 text-white text-sm font-medium rounded-md hover:bg-navy-800 disabled:opacity-50 flex items-center gap-2"
          >
            {saving && (
              <svg
                className="animate-spin h-4 w-4 text-white"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 12 0 12 0v4a8 8 0 00-8 8H0z"
                />
              </svg>
            )}
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default EditMenuItemModal;
