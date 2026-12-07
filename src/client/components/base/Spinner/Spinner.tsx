import { cn } from "../../../utils/cn";
import { Icon } from "../Icon/Icon";

export type SpinnerProps = {
  size?: number;
  className?: string;
};

export function Spinner({ size = 24, className }: SpinnerProps) {
  return (
    <div
      className={cn(
        "spinner-container inline-flex items-center justify-center",
        className,
      )}
    >
      <Icon name="Loader2" size={size} className="spinner-icon animate-spin" />
    </div>
  );
}
