import React from 'react';
import { AlertTriangle } from 'lucide-react';

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  message,
  confirmLabel,
  cancelLabel = 'Отмена',
  destructive = false,
  onConfirm,
  onCancel,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 bg-[#102033]/55 flex items-center justify-center p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="bg-white border border-[#C4D3DF] rounded-[6px] w-full max-w-md shadow-xl overflow-hidden">
        <div className="p-6 space-y-3">
          <div className="flex items-start gap-3">
            <div
              className={`w-9 h-9 rounded-[5px] flex items-center justify-center shrink-0 ${
                destructive ? 'bg-[#FEF2F2] text-[#C81E1E]' : 'bg-[#FFFBEB] text-[#B45309]'
              }`}
            >
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="space-y-1.5">
              <h2 id="confirm-dialog-title" className="text-base font-bold text-[#102033]">
                {title}
              </h2>
              <p className="text-sm text-[#465B70] leading-relaxed">{message}</p>
            </div>
          </div>
        </div>
        <div className="px-6 py-3.5 bg-[#F5F8FA] border-t border-[#D1DCE5] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm font-semibold rounded-[5px] border border-[#C4D3DF] bg-white text-[#283B4E] hover:bg-[#EEF2F5] whitespace-nowrap"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`px-4 py-2 text-sm font-semibold rounded-[5px] text-white whitespace-nowrap ${
              destructive
                ? 'bg-[#C81E1E] hover:bg-[#A61717]'
                : 'bg-[#0E4D92] hover:bg-[#0B3D75]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
