Revise the LinkedIn post below according to the author's feedback.

TOPIC: $topic
TONE: $tone
POST TYPE: $post_type

CURRENT POST:
$current_post

AUTHOR'S FEEDBACK (apply it; it overrides the guidelines below when they conflict):
$feedback

RESEARCH INSIGHTS (the only facts you may use):
$research_insights

REVISION GUIDELINES:
- Change what the feedback asks for and keep what already works
- Strong first line (hook)
- Short paragraphs (1-2 sentences) with line breaks
- Do not invent statistics, quotes or results that are not in the research insights
- End with an engagement driver (question or CTA)
- At most 3000 characters

Return JSON:
{
    "post_content": "the complete revised LinkedIn post",
    "hook": "first line extracted",
    "word_count": "number",
    "facts_used": ["research points incorporated"]
}
