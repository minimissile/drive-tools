import { Check } from "lucide-react";
import "./workflow-progress.css";

export function WorkflowProgress({
  label,
  steps,
  active,
  canOpen,
  onOpen,
}: {
  label: string;
  steps: readonly string[];
  active: number;
  canOpen?(index: number): boolean;
  onOpen?(index: number): void;
}) {
  return (
    <ol className="workflow-progress" aria-label={label}>
      {steps.map((step, index) => {
        const state =
          index === active
            ? "current"
            : index < active
              ? "complete"
              : "upcoming";
        const content = (
          <>
            <span className="workflow-progress-marker" aria-hidden="true">
              {state === "complete" ? <Check size={13} /> : index + 1}
            </span>
            <span>{step}</span>
          </>
        );
        return (
          <li
            key={step}
            data-state={state}
            aria-current={!onOpen && state === "current" ? "step" : undefined}
          >
            {onOpen ? (
              <button
                type="button"
                aria-current={state === "current" ? "step" : undefined}
                disabled={state !== "current" && !canOpen?.(index)}
                onClick={() => onOpen(index)}
              >
                {content}
              </button>
            ) : (
              <span className="workflow-progress-label">{content}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
