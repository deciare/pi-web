/**
 * Minimum spacing between full Markdown reformat passes while text is being
 * appended quickly. The last appended text still gets its own pass once the
 * interval elapses; this only stops a token stream from reparsing every frame.
 */
export const markdownStreamingCadence = { intervalMs: 80 };
