export interface ResumeMatchAnalysis {
  score: number;
  summary: string;
  strengths: string[];
  gaps: string[];
  keywords: { matched: string[]; missing: string[] };
  recommendation: string;
  interviewReadiness: 'Low' | 'Medium' | 'High';
}

const DEFAULT_GROQ_MODELS = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
];

function extractJsonText(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const withoutFences = withoutThink
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();

  const firstBrace = withoutFences.indexOf('{');
  const lastBrace = withoutFences.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return withoutFences.slice(firstBrace, lastBrace + 1);
  }
  return withoutFences;
}

function normalizeReadiness(value: unknown): 'Low' | 'Medium' | 'High' {
  if (value === 'Low' || value === 'Medium' || value === 'High') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'low') return 'Low';
    if (normalized === 'high') return 'High';
  }
  return 'Medium';
}

async function requestGroqCompletion(
  apiKey: string,
  model: string,
  jobDescription: string,
  resumeText: string
) {
  const response = await fetch(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_completion_tokens: 2048,
        temperature: 0.3,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You are an expert ATS resume analyzer. Always respond with valid JSON only, no markdown, no explanation.',
          },
          {
            role: 'user',
            content: `Analyze this resume against the job description.
Respond with ONLY this JSON structure:
{
  "score": <number 0-100>,
  "summary": "<2-3 sentence assessment>",
  "strengths": ["<s1>", "<s2>", "<s3>", "<s4>"],
  "gaps": ["<g1>", "<g2>", "<g3>"],
  "keywords": {
    "matched": ["<k1>", "<k2>", "<k3>", "<k4>"],
    "missing": ["<k1>", "<k2>", "<k3>"]
  },
  "recommendation": "<one specific actionable tip>",
  "interviewReadiness": "<Low or Medium or High>"
}

Job Description:
${jobDescription}

Resume:
${resumeText}`,
          },
        ],
      }),
    }
  );

  const data = await response.json();
  return { response, data };
}

export async function analyzeResumeMatch(
  jobDescription: string,
  resumeText: string
): Promise<ResumeMatchAnalysis> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured');
  }

  const configuredModel = process.env.GROQ_MODEL?.trim();
  const models = configuredModel
    ? [configuredModel, ...DEFAULT_GROQ_MODELS.filter((m) => m !== configuredModel)]
    : DEFAULT_GROQ_MODELS;

  let data: {
    error?: { message?: string; code?: string };
    choices?: Array<{ message?: { content?: string } }>;
  } | null = null;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const result = await requestGroqCompletion(
      apiKey,
      model,
      jobDescription,
      resumeText
    );
    data = result.data;

    if (result.response.ok) {
      break;
    }

    const isModelError =
      result.response.status === 404 ||
      data?.error?.code === 'model_not_found' ||
      data?.error?.code === 'model_decommissioned';

    if (!isModelError || i === models.length - 1) {
      throw new Error(data?.error?.message || 'Groq API error');
    }
  }

  const text = data?.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error('Empty response from AI model');
  }

  const cleaned = extractJsonText(text);
  const parsed = JSON.parse(cleaned) as Record<string, unknown>;

  const rawScore = Number(parsed.score);
  const score = Number.isFinite(rawScore)
    ? Math.min(100, Math.max(0, Math.round(rawScore)))
    : 0;

  const keywordsRaw =
    parsed.keywords && typeof parsed.keywords === 'object'
      ? (parsed.keywords as Record<string, unknown>)
      : {};

  return {
    score,
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    strengths: Array.isArray(parsed.strengths)
      ? parsed.strengths.map(String)
      : [],
    gaps: Array.isArray(parsed.gaps) ? parsed.gaps.map(String) : [],
    keywords: {
      matched: Array.isArray(keywordsRaw.matched)
        ? keywordsRaw.matched.map(String)
        : [],
      missing: Array.isArray(keywordsRaw.missing)
        ? keywordsRaw.missing.map(String)
        : [],
    },
    recommendation:
      typeof parsed.recommendation === 'string' ? parsed.recommendation : '',
    interviewReadiness: normalizeReadiness(parsed.interviewReadiness),
  };
}