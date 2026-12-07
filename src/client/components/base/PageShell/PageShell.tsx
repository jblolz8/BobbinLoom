import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "../../../utils/cn";

export interface PageShellProps extends HTMLAttributes<HTMLElement> {
  children?: ReactNode;
}

export interface PageShellSectionProps extends HTMLAttributes<HTMLElement> {
  /** Removes inner padding and hides outer overflow so child panes can manage their own independent scrollbars. */
  flush?: boolean;
  children?: ReactNode;
}

const PageShellRoot = forwardRef<HTMLElement, PageShellProps>(
  function PageShell({ className, children, ...props }, ref) {
    return (
      <main
        ref={ref}
        className={cn(
          "base-page-shell flex-1 flex flex-col overflow-y-auto p-0 min-h-0 bg-canvas",
          className,
        )}
        {...props}
      >
        {children}
      </main>
    );
  },
);

const PageShellSection = forwardRef<HTMLElement, PageShellSectionProps>(
  function PageShellSection(
    { flush = false, className, children, ...props },
    ref,
  ) {
    return (
      <section
        ref={ref}
        data-flush={flush ? "true" : undefined}
        className={cn(
          "base-page-shell__section w-full max-w-[var(--workspace-max-width,80%)] mx-auto box-border flex flex-col [container-type:inline-size] [container-name:workspace] max-md:max-w-full",
          flush
            ? "base-page-shell__section--flush overflow-hidden p-0 flex-1 min-h-0 max-md:p-0"
            : "py-6 px-[clamp(0.85rem,2.5vw,2rem)] flex-[1_0_auto] max-md:p-4",
          className,
        )}
        {...props}
      >
        {children}
      </section>
    );
  },
);

export const PageShell = Object.assign(PageShellRoot, {
  Section: PageShellSection,
});

export default PageShell;
