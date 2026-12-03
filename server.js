const express = require('express');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
// API Key などの環境変数は .env.local から読み込む
require('dotenv').config({ path: '.env.local' });

const app = express();
const PORT = process.env.PORT || 8080;

app.use(express.json());
app.use(express.static('public'));

const VOTER_COOKIE_NAME = 'dajare_voter_id';

function getOrCreateVoterId(req, res) {
    const cookieHeader = req.headers.cookie || '';
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${VOTER_COOKIE_NAME}=([^;]+)`));
    const existingId = match?.[1];
    if (existingId && /^[\w-]{1,100}$/.test(existingId)) return existingId;

    const voterId = randomUUID();
    const isHttps = req.secure || req.get('x-forwarded-proto') === 'https';
    const secure = isHttps || process.env.NODE_ENV === 'production' ? '; Secure' : '';
    res.append('Set-Cookie', `${VOTER_COOKIE_NAME}=${voterId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secure}`);
    return voterId;
}

// ダジャレ掲示板は、同じサーバーを使う全ユーザーで共有する JSON ファイルに保存する。
const BOARD_FILE = path.join(__dirname, 'data', 'dajare-board.json');
fs.mkdirSync(path.dirname(BOARD_FILE), { recursive: true });
if (!fs.existsSync(BOARD_FILE)) fs.writeFileSync(BOARD_FILE, '[]\n', 'utf8');
const MAX_BOARD_POSTS = 300;

function readBoard() {
    try {
        const posts = JSON.parse(fs.readFileSync(BOARD_FILE, 'utf8'));
        return Array.isArray(posts) ? posts : [];
    } catch (error) {
        console.error('Could not read dajare board:', error);
        return [];
    }
}

function writeBoard(posts) {
    const temporaryFile = `${BOARD_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryFile, `${JSON.stringify(posts, null, 2)}\n`, 'utf8');
    fs.renameSync(temporaryFile, BOARD_FILE);
}

app.get('/api/dajare-board', (req, res) => {
    const voterId = getOrCreateVoterId(req, res);
    const posts = readBoard().slice(-MAX_BOARD_POSTS).reverse();
    const data = posts.map((post) => serializePost(post, voterId));
    const ranking = buildBiweeklyRanking(posts);
    res.json({ data, ranking, rankingPeriodDays: 14 });
});

app.post('/api/dajare-board', (req, res) => {
    const { text, wordplay = '', keyword = '', nickname = '' } = req.body || {};
    if (typeof text !== 'string' || !text.trim() || text.trim().length > 500) {
        return res.status(400).json({ error: 'ダジャレは1〜500文字で入力してください。' });
    }
    if (typeof wordplay !== 'string' || wordplay.length > 500 || typeof keyword !== 'string' || keyword.length > 15) {
        return res.status(400).json({ error: '投稿内容を確認してください。' });
    }
    if (typeof nickname !== 'string' || nickname.trim().length > 20) {
        return res.status(400).json({ error: 'ニックネームは20文字以内で入力してください。' });
    }

    const post = {
        id: randomUUID(),
        nickname: nickname.trim() || '通りすがり',
        text: text.trim(),
        wordplay: wordplay.trim(),
        keyword: keyword.trim(),
        createdAt: new Date().toISOString(),
    };

    try {
        const posts = [...readBoard(), post].slice(-MAX_BOARD_POSTS);
        writeBoard(posts);
        res.status(201).json({ data: post });
    } catch (error) {
        console.error('Could not save dajare board post:', error);
        res.status(500).json({ error: '投稿を保存できませんでした。' });
    }
});

app.post('/api/dajare-board/:postId/comments', (req, res) => {
    const { text, nickname = '' } = req.body || {};
    if (typeof text !== 'string' || !text.trim() || text.trim().length > 300) {
        return res.status(400).json({ error: 'コメントは1〜300文字で入力してください。' });
    }
    if (typeof nickname !== 'string' || nickname.trim().length > 20) {
        return res.status(400).json({ error: 'ニックネームは20文字以内で入力してください。' });
    }

    try {
        const posts = readBoard();
        const post = posts.find((entry) => entry.id === req.params.postId);
        if (!post) return res.status(404).json({ error: '投稿が見つかりません。' });
        const comments = Array.isArray(post.comments) ? post.comments : [];
        const comment = {
            id: randomUUID(),
            nickname: nickname.trim() || '通りすがり',
            text: text.trim(),
            createdAt: new Date().toISOString(),
        };
        post.comments = [...comments, comment].slice(-100);
        writeBoard(posts);
        res.status(201).json({ data: comment });
    } catch (error) {
        console.error('Could not save dajare board comment:', error);
        res.status(500).json({ error: 'コメントを保存できませんでした。' });
    }
});

app.put('/api/dajare-board/:postId/rating', (req, res) => {
    const { value } = req.body || {};
    if (!Number.isInteger(value) || value < 1 || value > 5) {
        return res.status(400).json({ error: '評価を確認してください。' });
    }

    try {
        const voterId = getOrCreateVoterId(req, res);
        const posts = readBoard();
        const post = posts.find((entry) => entry.id === req.params.postId);
        if (!post) return res.status(404).json({ error: '投稿が見つかりません。' });
        const ratings = Array.isArray(post.ratings) ? post.ratings : [];
        const existingRating = ratings.find((rating) => rating.voterId === voterId);
        if (existingRating) {
            existingRating.value = value;
            existingRating.createdAt = new Date().toISOString();
        } else {
            ratings.push({ voterId, value, createdAt: new Date().toISOString() });
        }
        post.ratings = ratings;
        writeBoard(posts);
        res.json({ data: serializePost(post, voterId) });
    } catch (error) {
        console.error('Could not save dajare board rating:', error);
        res.status(500).json({ error: '評価を保存できませんでした。' });
    }
});

function serializePost(post, voterId = '') {
    const { ratings: storedRatings, ...publicPost } = post;
    const ratings = Array.isArray(storedRatings) ? storedRatings : [];
    const average = ratings.length
        ? ratings.reduce((total, rating) => total + rating.value, 0) / ratings.length
        : 0;
    return {
        ...publicPost,
        comments: Array.isArray(post.comments) ? post.comments : [],
        ratingAverage: Number(average.toFixed(1)),
        ratingCount: ratings.length,
        userRating: ratings.find((rating) => rating.voterId === voterId)?.value || 0,
    };
}

function buildBiweeklyRanking(posts) {
    const periodStart = Date.now() - 14 * 24 * 60 * 60 * 1000;
    return posts.map((post) => {
        const recentRatings = (Array.isArray(post.ratings) ? post.ratings : [])
            .filter((rating) => new Date(rating.createdAt).getTime() >= periodStart);
        if (!recentRatings.length) return null;
        const average = recentRatings.reduce((total, rating) => total + rating.value, 0) / recentRatings.length;
        return {
            id: post.id,
            nickname: post.nickname,
            text: post.text,
            keyword: post.keyword,
            createdAt: post.createdAt,
            ratingAverage: Number(average.toFixed(1)),
            ratingCount: recentRatings.length,
        };
    }).filter(Boolean)
        .sort((a, b) => b.ratingAverage - a.ratingAverage || b.ratingCount - a.ratingCount || b.createdAt.localeCompare(a.createdAt))
        .slice(0, 5);
}

// ===== 設定 =====
// 利用するLLMプロバイダを選択します（'openai' または 'gemini'）
const PROVIDER = 'openai';

// プロバイダごとに利用するモデル
const MODELS = {
    openai: 'gpt-6-luna',        // OpenAI（デフォルト）
    gemini: 'gemini-4-hydrogen', // Google Gemini
};
const MODEL = MODELS[PROVIDER];

// アプリごとに専用プロンプトを使う。quiz は従来の画面との互換用。
const PROMPT_FILES = {
    quiz: 'quiz-prompt.md',
    dajare: 'prompt.md',
};
const promptTemplates = {};
try {
    for (const [appName, fileName] of Object.entries(PROMPT_FILES)) {
        promptTemplates[appName] = fs.readFileSync(fileName, 'utf8');
    }
} catch (error) {
    console.error('Error reading prompt template:', error);
    process.exit(1);
}

const OPENAI_API_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';

// public/ 内の .html 一覧を返す（index.html がこの一覧を使ってリンクを表示する）
app.get('/api/pages', (req, res) => {
    const files = fs.readdirSync('public')
        .filter(name => name.endsWith('.html') && name !== 'index.html');
    res.json(files);
});

// 問題数の上限（過剰なリクエストでトークンを浪費しないようにする）
const MAX_COUNT = 20;

app.post('/api/', async (req, res) => {
    try {
        // title と、変数置換に使うその他のキーを受け取る
        // （prompt.md がプロンプトを定義するので、リクエストでの上書きは許可しない）
        const { title = 'Generated Content', app = 'quiz', ...variables } = req.body;

        if (!Object.prototype.hasOwnProperty.call(promptTemplates, app)) {
            return res.status(400).json({ error: 'Unknown app.' });
        }

        // ダジャレ生成は入力と生成数を制限し、過剰なリクエストを防ぐ
        if (app === 'dajare') {
            if (typeof variables.keyword !== 'string' || !variables.keyword.trim() || variables.keyword.trim().length > 15) {
                return res.status(400).json({ error: 'キーワードは1〜15文字で入力してください。' });
            }
            variables.keyword = variables.keyword.trim();
            if (variables.count === undefined) variables.count = 3;
        }

        // count が指定されている場合は許可範囲内に収める
        if (variables.count !== undefined) {
            const count = Number(variables.count);
            const maxCount = app === 'dajare' ? 5 : MAX_COUNT;
            if (!Number.isInteger(count) || count < 1 || count > maxCount) {
                return res.status(400).json({
                    error: `count must be an integer between 1 and ${maxCount}`,
                });
            }
            variables.count = count;
        }

        // prompt.md のテンプレート変数 ${key} をリクエストの値で置換する
        const finalPrompt = fillTemplate(promptTemplates[app], variables);

        let result;
        if (PROVIDER === 'openai') {
            result = await callOpenAI(finalPrompt);
        } else if (PROVIDER === 'gemini') {
            result = await callGemini(finalPrompt);
        } else {
            return res.status(400).json({ error: 'Invalid provider configuration' });
        }

        res.json({
            title: title,
            data: result,
        });

    } catch (error) {
        // 詳細はサーバーログにのみ出力し、クライアントには汎用メッセージを返す
        console.error('API Error:', error);
        res.status(500).json({ error: 'Failed to generate content. Please try again.' });
    }
});

// prompt.md 内の ${key} を variables の値で安全に置換する
function fillTemplate(template, variables) {
    return template.replace(/\$\{(\w+)\}/g, (match, key) => {
        return Object.prototype.hasOwnProperty.call(variables, key)
            ? String(variables[key])
            : match; // 対応する値がなければそのまま残す
    });
}

async function callOpenAI(prompt) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
        throw new Error('OPENAI_API_KEY environment variable is not set');
    }

    const response = await fetch(OPENAI_API_ENDPOINT, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
            model: MODEL,
            messages: [
                { role: 'system', content: prompt }
            ],
            max_completion_tokens: 2000,
            response_format: { type: "json_object" }
        })
    });

    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error?.message || 'OpenAI API error');
    }

    const data = await response.json();
    const responseText = data.choices[0].message.content;
    return extractArray(responseText);
}

async function callGemini(prompt) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        throw new Error('GEMINI_API_KEY environment variable is not set');
    }

    const response = await fetch(`${GEMINI_API_BASE_URL}${MODEL}:generateContent?key=${apiKey}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            contents: [{
                parts: [{ text: prompt }]
            }],
            generationConfig: {
                // 思考型モデルでは思考トークンもこの上限に含まれるため、余裕を持たせる
                maxOutputTokens: 8192,
                response_mime_type: "application/json",
                // クイズ生成に深い思考は不要。HIGH（既定）だと思考で上限に達し JSON が途中で切れることがある
                thinkingConfig: { thinkingLevel: "LOW" }
            }
        })
    });

    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error?.message || 'Gemini API error');
    }

    const data = await response.json();
    const responseText = data.candidates[0].content.parts[0].text;
    return extractArray(responseText);
}

// LLM が返した JSON 文字列を JSON.parse() で処理し、data 配列を取り出す
function extractArray(responseText) {
    let parsedData;
    try {
        parsedData = JSON.parse(responseText);
    } catch (parseError) {
        throw new Error('Failed to parse LLM response: ' + parseError.message);
    }

    if (!parsedData || !Array.isArray(parsedData.data)) {
        throw new Error('The LLM response must contain a data array.');
    }
    return parsedData.data;
}

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`Config: ${PROVIDER} - ${MODEL}`);
});
