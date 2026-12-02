export interface ConsentSummaryState<T> {
	query: string | null;
	request: T | null;
	checked: boolean;
}

/** The summary is valid only for the exact signed query the Allow action will submit. */
export function consentSummaryFor<T>(
	summary: ConsentSummaryState<T>,
	query: string | null,
): ConsentSummaryState<T> {
	return summary.query === query ? summary : { query, request: null, checked: false };
}
