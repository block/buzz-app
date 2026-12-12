import { Button } from "../shared/design-system/ui/Button";

/** A text link that opens a web page outside Buzz. */
export function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: string;
}) {
  return (
    <Button
      variant="link"
      size="text"
      nativeButton={false}
      role="link"
      render={<a href={href} target="_blank" rel="noreferrer" />}
    >
      {children}
    </Button>
  );
}
