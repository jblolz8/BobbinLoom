import React from "react";
import { Button, Card, Stack, StatusMessage, Text } from "../../base";

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Shallow-compared keys that automatically clear an error state when changed
   *  (e.g., `[route, activePlaythroughId, homeTab]` or `[activeModal]`). */
  resetKeys?: readonly unknown[];
  /** Heading shown in the fallback panel. */
  fallbackTitle?: string;
  /** Optional subtitle explaining the recovery scope. */
  fallbackDescription?: string;
  /** Called right before clearing the boundary error when the user clicks "Try Again". */
  onReset?: () => void;
  /** Optional safe escape callback (e.g., reset session & navigate Home). Invoked
   *  BEFORE clearing boundary state so a throwing view unmounts instead of looping. */
  onReturnHome?: () => void;
  /** Show a full-page reload button (useful for root shell or stale chunk imports). */
  showReload?: boolean;
  /** Optional error logger hook (defaults to `console.error`). */
  onError?: (error: Error, errorInfo: React.ErrorInfo) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: unknown;
}

function resetKeysChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (prev === next) return false;
  if (!prev || !next || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    if (this.props.onError) {
      this.props.onError(error, errorInfo);
    } else {
      console.error("[ErrorBoundary] Uncaught render error:", error, errorInfo);
    }
  }

  componentDidUpdate(
    prevProps: ErrorBoundaryProps,
    prevState: ErrorBoundaryState,
  ): void {
    if (
      prevState.hasError &&
      this.state.hasError &&
      resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.setState({ hasError: false, error: null });
    }
  }

  private handleReset = () => {
    this.props.onReset?.();
    this.setState({ hasError: false, error: null });
  };

  private handleReturnHome = () => {
    this.props.onReturnHome?.();
    this.setState({ hasError: false, error: null });
  };

  private handleReload = () => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    const { hasError, error } = this.state;
    if (!hasError) {
      return this.props.children;
    }

    const title = this.props.fallbackTitle ?? "Something went wrong";
    const description =
      this.props.fallbackDescription ??
      "An unexpected display error occurred in this view. Your saved data is safe on disk.";
    const detail =
      error instanceof Error ? error.message || String(error) : String(error ?? "");

    return (
      <div style={{ padding: "24px", maxWidth: "600px", margin: "24px auto" }}>
        <Card variant="panel" padding="lg" fullWidth>
          <Stack direction="column" align="stretch" gap="md">
            <StatusMessage variant="banner" tone="err" detail={detail}>
              {title}
            </StatusMessage>
            <Text as="p" size="sm" tone="secondary" leading="relaxed">
              {description}
            </Text>
            <Stack direction="row" align="center" gap="sm" wrap>
              <Button
                variant="primary"
                size="sm"
                leftIcon="RotateCcw"
                onClick={this.handleReset}
              >
                Try Again
              </Button>
              {this.props.onReturnHome ? (
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon="Home"
                  onClick={this.handleReturnHome}
                >
                  Return Home
                </Button>
              ) : null}
              {this.props.showReload ? (
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon="RefreshCw"
                  onClick={this.handleReload}
                >
                  Reload App
                </Button>
              ) : null}
            </Stack>
          </Stack>
        </Card>
      </div>
    );
  }
}

export default ErrorBoundary;
