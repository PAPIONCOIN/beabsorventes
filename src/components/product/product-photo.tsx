import { cn } from "@/lib/utils";

export function ProductPhoto({
  src,
  alt,
  className,
  imgClassName,
  priority = false,
}: {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  priority?: boolean;
}) {
  return (
    <div className={cn("overflow-hidden bg-surface", className)}>
      <img
        src={src}
        alt={alt}
        loading={priority ? "eager" : "lazy"}
        decoding="async"
        fetchPriority={priority ? "high" : "auto"}
        className={cn(
          "h-full w-full object-cover",
          imgClassName,
        )}
      />
    </div>
  );
}
