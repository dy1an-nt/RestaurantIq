import { useState, useRef, KeyboardEvent } from 'react';
import Icon from '../Icons';

interface Props {
  onSend: (content: string) => void;
  disabled: boolean;
  placeholder?: string;
}

export default function Composer({ onSend, disabled, placeholder = 'Ask anything about your restaurant…' }: Props) {
  const [value, setValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const canSend = !disabled && value.trim().length > 0;

  function submit() {
    if (!canSend) return;
    onSend(value.trim());
    setValue('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  function handleInput() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }

  const nearLimit = value.length > 1800;

  return (
    <div className="border-t border-line bg-white px-4 py-3">
      {nearLimit && (
        <p className="text-xs text-warn mb-1">{value.length}/2000 characters</p>
      )}
      <div className="flex items-end gap-2">
        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          placeholder={placeholder}
          maxLength={2000}
          className="flex-1 resize-none rounded-md border border-line px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-500 focus:border-transparent disabled:opacity-50 disabled:bg-canvas"
          style={{ minHeight: '40px', maxHeight: '120px' }}
        />
        <button
          onClick={submit}
          disabled={!canSend}
          className="flex-shrink-0 w-10 h-10 flex items-center justify-center rounded-md bg-navy-700 text-white hover:bg-navy-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          aria-label="Send"
        >
          <Icon name="send" size={16} />
        </button>
      </div>
    </div>
  );
}
