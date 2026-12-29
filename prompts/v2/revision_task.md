Revise one LinkedIn post according to its author's feedback.

TOPIC: $topic
TONE: $tone
POST TYPE: $post_type

CURRENT POST:
$current_post

AUTHOR'S FEEDBACK (apply it; where it conflicts with the rules below, the feedback wins):
$feedback

RESEARCH INSIGHTS (the only facts you may use):
$research_insights

TONE GUIDE:
- professional: precise and confident, no slang, still warm and human
- casual: conversational, contractions, short sentences, like talking to a colleague
- thought-leader: opinionated and forward-looking, takes a clear stance and defends it

REVISION RULES:
- Make the changes the feedback asks for, and keep everything that already works: do not rewrite from scratch unless asked.
- The first line is the hook: under 15 words, specific, and impossible to scroll past.
- Paragraphs of 1-2 short sentences, separated by blank lines.
- Never invent statistics, quotes, companies or results that are not in the current post or the research insights. If the feedback asks for a fact the research does not support, leave it out.
- No buzzwords or clichés: game-changer, synergy, disruptive, leverage, unlock, revolutionize, paradigm shift, "excited to share", "humbled".
- Plain text only: no markdown, no bold, no bullet symbols other than simple hyphens. At most 3 hashtags, on the last line.
- End with one specific question or call to action, unless the feedback says otherwise.
- At most 3000 characters.

Return ONLY valid JSON, no extra text. Inside "post_content", write line breaks as \n.
{
    "post_content": "the complete revised LinkedIn post",
    "hook": "the first line of the post, exactly as written",
    "word_count": 0,
    "facts_used": ["each research fact used in the post"]
}
