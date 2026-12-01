import { instagramUrl } from "@/lib/constants";
import type { SiteSettings } from "@/lib/types";
import { Container } from "@/components/ui/Container";

/**
 * What the site says while orders are paused, when the admin has left the
 * message box empty. One sentence for every page that needs it, so the home
 * page, the order page and the band below cannot drift apart.
 */
export const ORDERS_PAUSED_FALLBACK = "I'm taking a break from baking for now.";

export function ordersPausedText(settings: Pick<SiteSettings, "ordersClosedMessage">): string {
	return settings.ordersClosedMessage?.trim() || ORDERS_PAUSED_FALLBACK;
}

/**
 * The band under the header on every public page while orders are paused.
 * The menu stays up to browse, so without this a visitor could read a whole
 * product page before learning nothing on it can be ordered.
 */
export function BreakNotice({ settings }: { settings: SiteSettings }) {
	return (
		<div
			role="status"
			className="bg-rose border-line border-b">
			<Container
				width="wide"
				className="flex flex-col items-center gap-1 py-3 text-center text-sm sm:flex-row sm:justify-center sm:gap-2">
				<p>{ordersPausedText(settings)}</p>
				<a
					href={instagramUrl(settings.instagramHandle)}
					target="_blank"
					rel="noopener noreferrer"
					className="font-medium whitespace-nowrap underline underline-offset-4">
					Follow @{settings.instagramHandle} for news
				</a>
			</Container>
		</div>
	);
}
