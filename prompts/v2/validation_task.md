Review the LinkedIn post below before it is published.

POST CONTENT:
$post_content

ORIGINAL RESEARCH:
$research_insights

EXPECTED TONE: $tone

CHECK, IN THIS ORDER:
1. Accuracy: every number, name and claim must appear in the original research. List each one that does not, quoting the phrase.
2. Hook: would the first line stop a professional scrolling past? Is it under 15 words and specific?
3. Authenticity: does it sound like a real person with an opinion, or like a press release?
4. Clichés: quote every buzzword or stock phrase (for example "game-changer", "synergy", "disruptive", "leverage", "excited to share", "I'm humbled", generic motivational lines).
5. Tone: does it match the expected tone ($tone)?
6. Structure: short paragraphs, a clear point, a specific closing question, 150-300 words, no markdown, at most 3 hashtags.

SCORING (1-10, integer):
- 9-10: publish unchanged; no accuracy issues and no clichés
- 7-8: publish after small edits
- 5-6: needs a real rewrite of at least one part
- 1-4: start over
Any accuracy issue caps the score at 6.

Set "validation_passed" to true only when the score is 7 or higher and there are no accuracy issues.
Each suggestion must say what to change and how, for example: "Replace the hook with a line that leads with the 40% figure".

Return ONLY valid JSON, no extra text:
{
    "validation_passed": true,
    "score": 0,
    "accuracy_issues": ["each unsupported or wrong claim, quoted"],
    "quality_issues": ["each weakness in hook, structure, tone or clarity"],
    "cringe_flags": ["each cliché phrase found, quoted"],
    "suggestions": ["specific, actionable improvements"],
    "final_verdict": "ready to post / needs revision"
}
