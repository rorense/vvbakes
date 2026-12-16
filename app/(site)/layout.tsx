import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteHeader } from "@/components/site/SiteHeader";
import { DemoBanner } from "@/components/site/DemoBanner";
import { BreakNotice, ordersPausedText } from "@/components/site/BreakNotice";
import { BreakPopup } from "@/components/site/BreakPopup";
import { instagramUrl } from "@/lib/constants";
import { MiniCart } from "@/components/site/MiniCart";
import { SkipLink } from "@/components/ui/SkipLink";
import { getSettings, isDemoMode, readOrderableProducts } from "@/lib/queries";

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
	const [settings, products] = await Promise.all([getSettings(), readOrderableProducts()]);

	return (
		<>
			<SkipLink />
			{isDemoMode() ? <DemoBanner /> : null}
			<SiteHeader settings={settings} />
			{settings.ordersOpen ? null : (
				<>
					<BreakNotice settings={settings} />
					<BreakPopup
						message={ordersPausedText(settings)}
						instagramHandle={settings.instagramHandle}
						instagramHref={instagramUrl(settings.instagramHandle)}
					/>
				</>
			)}
			<main id="main">{children}</main>
			<SiteFooter settings={settings} />
			{/* Last, and straight inside the body, so it comes after everything
			    else in reading order and its sticky edge is held to the whole
			    page: at the end of the scroll it rests under the footer. Not
			    drawn at all while orders are paused: a basket left over from
			    before the break would only lead to a form that cannot be sent. */}
			{settings.ordersOpen ? <MiniCart products={products} /> : null}
		</>
	);
}
