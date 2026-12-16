import { jsonLdHtml } from "@/lib/seo";

/**
 * One structured-data block. The escaping, and why it matters, is in
 * `jsonLdHtml`: every block on the site goes through this component so there
 * is one copy of it to get right.
 */
export function JsonLd({ data }: { data: unknown }) {
	if (!data) return null;

	return (
		<script
			type="application/ld+json"
			dangerouslySetInnerHTML={{ __html: jsonLdHtml(data) }}
		/>
	);
}
