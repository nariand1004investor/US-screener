"use client";

import { useEffect, useRef, useState } from "react";
import {
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";

interface ApiKeyModalProps {
  isOpen: boolean;
  currentApiKey: string;
  pendingTicker: string | null;
  onClose: () => void;
  onSave: (apiKey: string) => void;
  onDelete: () => void;
}

export default function ApiKeyModal({
  isOpen,
  currentApiKey,
  pendingTicker,
  onClose,
  onSave,
  onDelete,
}: ApiKeyModalProps) {
  const [inputValue, setInputValue] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    setInputValue(currentApiKey);
    setShowKey(false);
    setErrorMsg("");

    const focusTimer = setTimeout(() => {
      inputRef.current?.focus();
    }, 10);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, currentApiKey]);

  if (!isOpen) return null;

  const hasSavedKey = currentApiKey.trim().length > 0;

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed) {
      setErrorMsg("Gemini API 키를 입력해 주세요.");
      inputRef.current?.focus();
      return;
    }
    setErrorMsg("");
    onSave(trimmed);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="api-key-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#e8f1fb] text-[#1d68b8]">
              <KeyRound className="h-4 w-4" />
            </div>
            <h2
              id="api-key-modal-title"
              className="text-base font-bold text-slate-900"
            >
              Gemini API 키 설정
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="모달 닫기"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-5 py-4">
          {pendingTicker && (
            <div className="rounded-lg border border-blue-200 bg-[#f1f6fc] px-3.5 py-2.5 text-xs font-medium text-[#1d68b8]">
              {pendingTicker} 10년치 재무제표를 다운로드하려면 먼저 Gemini API 키를
              입력해 주세요.
            </div>
          )}

          <div className="space-y-2.5">
            <p className="text-xs leading-relaxed text-slate-600">
              10년치 재무제표의 한글 계정과목 변환을 위해 본인의 Gemini API 키가
              필요합니다. 영문 원문 엑셀은 API 키 없이 바로 다운로드할 수 있으며,
              한글 번역본을 원할 때만 Gemini API 키를 입력해 주세요.
            </p>
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-[#1d68b8] transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc]"
            >
              <span>Google AI Studio에서 무료 API 키 발급받기 ↗</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="gemini-api-key-input"
              className="block text-xs font-semibold text-slate-700"
            >
              Gemini API 키
            </label>
            <div className="relative">
              <input
                ref={inputRef}
                id="gemini-api-key-input"
                type={showKey ? "text" : "password"}
                value={inputValue}
                onChange={(e) => {
                  setInputValue(e.target.value);
                  if (errorMsg) setErrorMsg("");
                }}
                placeholder="AIza..."
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-3 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
              />
              <button
                type="button"
                onClick={() => setShowKey((prev) => !prev)}
                aria-label={showKey ? "API 키 숨기기" : "API 키 보기"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                {showKey ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
            {errorMsg && (
              <p className="text-xs font-medium text-red-600">{errorMsg}</p>
            )}
          </div>

          <div className="flex items-start gap-2 rounded-lg border border-emerald-200/80 bg-emerald-50/70 px-3 py-2.5 text-[11.5px] leading-relaxed text-emerald-900">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <p>
              입력하신 API 키는 외부 서버에 저장되지 않으며, 현재 사용 중인
              브라우저(localStorage)에만 안전하게 보관됩니다.
            </p>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <div>
              {hasSavedKey && (
                <button
                  type="button"
                  onClick={onDelete}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>키 삭제</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                취소
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#1d68b8] px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#175496]"
              >
                저장
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
