"use client";

import Link from "next/link";
import { SITE_NAME } from "@/lib/constants";
import { ErrorBody } from "@/components/site/ErrorBody";
import { Container } from "@/components/ui/Container";

/**
 * Anything that throws above the route groups' own boundaries: chiefly the
 * public site's layout, which reads the settings before any page runs, so a
 * database that is down entirely fails there first and never reaches
 * app/(site)/error.tsx.
 *
 * It renders inside app/layout.tsx and nothing else. The site header cannot be
 * drawn without the settings that just failed to load, so this puts up the
 * name and a way home instead, and nothing that reads data.
 */
export default function RootError(props: {
	error: Error & { digest?: string };
	retry: () => void;
}) {
	return (
		<>
			<header className="border-line border-b">
				<Container className="py-5">
					<Link
						href="/"
						className="font-display text-2xl">
						{SITE_NAME}
					</Link>
				</Container>
			</header>
			<main id="main">
				<ErrorBody {...props} />
			</main>
		</>
	);
}
