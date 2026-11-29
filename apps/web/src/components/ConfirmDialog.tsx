import { useBackDismiss } from '../shared/use-back-dismiss.js';
import { useModalFocus } from '../shared/use-modal-focus.js';

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  eyebrow?: string;
  cancelLabel?: string;
  closeLabel?: string;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
  eyebrow = 'CONFIRM DELETION',
  cancelLabel = 'Cancel',
  closeLabel = 'Cancel deletion',
}: ConfirmDialogProps) {
  useBackDismiss(onCancel);
  const dialog = useModalFocus(onCancel);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <section
        ref={dialog}
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
      >
        <header>
          <div>
            <span className="eyebrow">{eyebrow}</span>
            <h2 id="confirm-dialog-title">{title}</h2>
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label={closeLabel}
            onClick={onCancel}
          >
            ×
          </button>
        </header>
        <p id="confirm-dialog-message">{message}</p>
        <div className="confirm-dialog-actions">
          <button className="secondary" type="button" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button className="danger" type="button" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
