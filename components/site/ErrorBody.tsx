"use client";

import { useEffect } from "react";
import { SITE_NAME, instagramUrl } from "@/lib/constants";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Container, Section } from "@/components/ui/Container";
import { SectionLabel } from "@/components/ui/SectionLabel";

/**
 * What a visitor sees when a page throws instead of rendering: in practice, the
 * database did not answer.
 *
 * Shared by the two error boundaries, which differ only in what surrounds them:
 *
 *   app/(site)/error.tsx   a page inside the group failed. The group's layout,
 *                          header and footer included, has already rendered.
 *   app/error.tsx          the group's layout failed itself, usually on the
 *                          settings read, so there is no header to sit under.
 *
 * Copy only, and no data reads of any kind: whatever just failed would fail
 * again here, and an error boundary that throws has nowhere left to go. That is
 * why the Instagram link uses the fixed handle and not the one in settings.
 *
 * The thrown error itself is never shown. In production Next replaces a server
 * error's message with a digest anyway, and the digest is what the server log
 * has, so that is the one thing worth printing to the console.
 */
export function ErrorBody({
	error,
	retry,
}: {
	error: Error & { digest?: string };
	retry: () => void;
}) {
	useEffect(() => {
		console.error(error);
	}, [error]);

	return (
		<Section
			tone="paper"
			size="loose">
			<title>{`Something went wrong | ${SITE_NAME}`}</title>
			<Container>
				<div className="flex flex-col gap-6">
					<SectionLabel>Something went wrong</SectionLabel>

					<h1
						className="text-4xl"
						style={{ fontVariationSettings: '"SOFT" 40, "WONK" 1' }}>
						This page didn&rsquo;t load.
					</h1>

					<p className="text-cocoa-soft max-w-lg text-lg">
						Something went wrong on my side, not yours. It usually clears up within a minute, so
						it&rsquo;s worth trying again. If it keeps happening,{" "}
						<a
							href={instagramUrl()}
							target="_blank"
							rel="noopener noreferrer"
							className="underline underline-offset-4">
							message me on Instagram
						</a>
						.
					</p>

					<div className="mt-2 flex flex-wrap gap-3">
						<Button
							size="lg"
							onClick={() => retry()}>
							Try again
						</Button>
						<ButtonLink
							href="/"
							variant="secondary"
							size="lg">
							Back to the start
						</ButtonLink>
					</div>
				</div>
			</Container>
		</Section>
	);
}
