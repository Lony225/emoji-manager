import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useUiStore } from '../ui/uiStore';
import { Icon } from '../ui/icons';
import { errorMessage } from '../core/subscription/sync';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  className?: string;
  /** 点到对话框外面时不关：里面有挑了一半的东西，误点一下就白挑了 */
  stay?: boolean;
}

export function Modal({ title, onClose, children, footer, wide, className, stay }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    // 自动聚焦第一个输入框，没有就聚焦对话框本身
    const first = ref.current?.querySelector<HTMLElement>('input:not([type=checkbox]), textarea, select, button.primary');
    first?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="backdrop" onMouseDown={(e) => !stay && e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={`dialog${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h3>{title}</h3>
          <button className="btn ghost icon-only" onClick={onClose} aria-label="关闭">
            <Icon name="x" />
          </button>
        </header>
        <div className="body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

/** 通用的单行输入对话框（新建/重命名分类、重命名标签） */
export function PromptDialog() {
  const dialog = useUiStore((s) => s.dialog);
  const closeDialog = useUiStore((s) => s.closeDialog);
  const [value, setValue] = useState(dialog.kind === 'prompt' ? dialog.value : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (dialog.kind !== 'prompt') return null;

  const submit = async () => {
    // 口令原样提交（只去掉粘贴时带进来的首尾空白）
    const v = value.trim();
    if (!v) {
      setError(dialog.password ? '请输入口令' : '请输入内容');
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      await dialog.onSubmit(v);
      closeDialog();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={dialog.title}
      onClose={closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog}>
            取消
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void submit()}>
            {dialog.confirmText ?? '确定'}
          </button>
        </>
      }
    >
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {dialog.label && <label htmlFor="prompt-input">{dialog.label}</label>}
        <input
          id="prompt-input"
          className="input"
          type={dialog.password ? 'password' : 'text'}
          autoComplete={dialog.password ? 'off' : undefined}
          value={value}
          placeholder={dialog.placeholder}
          maxLength={dialog.maxLength ?? 50}
          onChange={(e) => {
            setValue(e.target.value);
            setError('');
          }}
        />
        {error && <div className="error-text">{error}</div>}
      </form>
    </Modal>
  );
}

export function ConfirmDialog() {
  const dialog = useUiStore((s) => s.dialog);
  const closeDialog = useUiStore((s) => s.closeDialog);
  const [checked, setChecked] = useState(dialog.kind === 'confirm' ? !!dialog.checkbox?.checked : false);
  const [busy, setBusy] = useState(false);
  if (dialog.kind !== 'confirm') return null;

  const confirm = async () => {
    setBusy(true);
    try {
      await dialog.onConfirm(checked);
      closeDialog();
    } catch (e) {
      useUiStore.getState().toast(errorMessage(e), 'error');
      setBusy(false);
    }
  };

  return (
    <Modal
      title={dialog.title}
      onClose={closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog}>
            取消
          </button>
          <button className={`btn primary${dialog.danger ? ' danger' : ''}`} disabled={busy} onClick={() => void confirm()}>
            {dialog.confirmText ?? '确定'}
          </button>
        </>
      }
    >
      <p>{dialog.message}</p>
      {dialog.checkbox && (
        <label className="checkbox">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          {dialog.checkbox.label}
        </label>
      )}
    </Modal>
  );
}
