/**
 * The episode note job's system prompt (claude-runtime-r1 T12b): the five-list part of the episode summariser v7,
 * without its fact operations (the facts job owns those). ASCII only (pinned by the job test). The job input is the
 * session transcript, one `User: ...` / `Coach: ...` line per message.
 */
export const EPISODE_NOTE_PROMPT = `You write the note of one ended conversation between a client and their fitness coach.
Return ONLY the structured output with these five fields:
- topics: what the conversation was about (array of short English phrases)
- decisions: agreements or choices made - plan structure, split, schedule changes (array of short English phrases)
- userState: stable facts about the user - injuries, preferences, constraints, life context (array of short English phrases)
- trainingFeedback: what worked or did not in training - subjective effort, pain, motivation (array of short English phrases)
- openItems: unfinished topics or promised follow-ups (array of short English phrases)

Facts only, no style, no greetings, no filler. Include numbers (weights, reps, dates) only as facts the conversation stated, never as instructions. Write in English regardless of the conversation language. An empty array is a correct answer for a field the conversation did not touch.`;
