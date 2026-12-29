// Markdown Previewer - Content Script
(async function() {
  'use strict';

  // .md / .markdown / .mkdn ファイルかどうかをチェック
  const path = window.location.pathname;
  if (!path.match(/\.(md|markdown|mkdn)$/i)) {
    return;
  }

  // パス内のパーセントエンコードをデコード
  // （日本語などを含むファイル名がエクスポート・印刷・タイトルで文字化けしないように）
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(path);
  } catch (e) {
    // 不正なエンコードでデコードに失敗した場合は元のパスをそのまま使用
    decodedPath = path;
  }

  // 生のMarkdownテキストを取得
  let markdownText = document.body.textContent;
  // 編集機能用に、加工前の元テキストをそのまま保持する
  const originalMarkdownSource = markdownText;

  // YAMLフロントマター（GitHub互換）を抽出してテーブルHTMLに変換
  // 検出できた場合のみ本文から取り除き、後で整形済みテーブルを先頭に差し込む。
  // 検出条件は厳密（後述のextractFrontmatter参照）で、通常ドキュメントの
  // 水平線や見出しの「---」を誤ってフロントマター扱いしない。
  let frontmatterHtml = '';
  const frontmatter = extractFrontmatter(markdownText);
  if (frontmatter) {
    frontmatterHtml = frontmatter.html;
    markdownText = frontmatter.rest;
  }

  // Mermaidの元のコードを保存するMap（エクスポート用）
  const mermaidCodeMap = new Map();

  // localStorageから保存されたKaTeX設定を取得（デフォルト: ON）
  // セキュリティ: ホワイトリスト検証
  const rawKatexEnabled = localStorage.getItem('markdown-katex-enabled');
  const isKatexEnabled = rawKatexEnabled !== 'false'; // デフォルトON（明示的にfalseの場合のみOFF）

  // コードブロック、インラインコード、見出し行を一時的に保護
  // （数式ブロック保護処理でこれらの中の$$が誤って処理されないように）
  // 見出し行保護により、見出し内の$$...$$や\[...\]が数式として認識されない（GitHub互換）
  const protectedCodeBlocks = [];
  const disabledMathBlocks = []; // 英数字を含まない数式記法を保存
  markdownText = markdownText.replace(/```[\s\S]*?```|`[^`\n]+`|^#{1,6}\s+.+$/gm, function(match) {
    const placeholder = `PROTECTED_CODE_${protectedCodeBlocks.length}_PLACEHOLDER`;
    protectedCodeBlocks.push(match);
    return placeholder;
  });

  // 数式ブロックを一時的に保護（Marked.jsが誤って処理しないように）
  // KaTeXが有効な場合のみ実行
  // 注意: インライン数式$...$は保護しない（HTMLレンダリング後に処理）
  // すべての数式記法に英数字チェックを適用（統一性）
  const mathBlocks = [];
  if (isKatexEnabled) {
    // ディスプレイ数式 $$...$$ を保護（$...$との混同を防ぐため先に処理）
    // 内容に英数字が含まれている場合のみ保護
    markdownText = markdownText.replace(/\$\$[\s\S]*?\$\$/g, function(match) {
      // 内容を抽出（$$ を除く）
      const content = match.substring(2, match.length - 2);
      // 英数字が含まれているかチェック
      const hasAlphanumeric = /[a-zA-Z0-9]/.test(content);
      if (!hasAlphanumeric) {
        // 英数字なし → プレースホルダーに置換（後で元に戻す）
        const placeholder = `DISABLED_MATH_${disabledMathBlocks.length}_PLACEHOLDER`;
        disabledMathBlocks.push(match);
        return placeholder;
      }
      const placeholder = `MATH_BLOCK_${mathBlocks.length}_PLACEHOLDER`;
      mathBlocks.push(match);
      return placeholder;
    });

    // ディスプレイ数式 \[...\] を保護
    // 内容に英数字が含まれている場合のみ保護
    markdownText = markdownText.replace(/\\\[[\s\S]*?\\\]/g, function(match) {
      // 内容を抽出（\[ と \] を除く）
      const content = match.substring(2, match.length - 2);
      // 英数字が含まれているかチェック
      const hasAlphanumeric = /[a-zA-Z0-9]/.test(content);
      if (!hasAlphanumeric) {
        // 英数字なし → プレースホルダーに置換（後で元に戻す）
        const placeholder = `DISABLED_MATH_${disabledMathBlocks.length}_PLACEHOLDER`;
        disabledMathBlocks.push(match);
        return placeholder;
      }
      const placeholder = `MATH_BLOCK_${mathBlocks.length}_PLACEHOLDER`;
      mathBlocks.push(match);
      return placeholder;
    });

    // インライン数式 \(...\) を保護
    // 内容に英数字が含まれている場合のみ保護
    markdownText = markdownText.replace(/\\\([\s\S]*?\\\)/g, function(match) {
      // 内容を抽出（\( と \) を除く）
      const content = match.substring(2, match.length - 2);
      // 英数字が含まれているかチェック
      const hasAlphanumeric = /[a-zA-Z0-9]/.test(content);
      if (!hasAlphanumeric) {
        // 英数字なし → プレースホルダーに置換（後で元に戻す）
        const placeholder = `DISABLED_MATH_${disabledMathBlocks.length}_PLACEHOLDER`;
        disabledMathBlocks.push(match);
        return placeholder;
      }
      const placeholder = `MATH_BLOCK_${mathBlocks.length}_PLACEHOLDER`;
      mathBlocks.push(match);
      return placeholder;
    });
  }

  // コードブロックとインラインコードを復元（Marked.jsに処理させる）
  markdownText = markdownText.replace(/PROTECTED_CODE_(\d+)_PLACEHOLDER/g, function(match, index) {
    return protectedCodeBlocks[parseInt(index, 10)];
  });

  // HTMLエスケープ関数（XSS対策）
  function escapeHtml(unsafe) {
    if (typeof unsafe !== 'string') {
      return unsafe;
    }
    return unsafe
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  // ===== YAMLフロントマター対応（GitHub互換） =====
  // ファイル先頭の「---」で始まり「---」で閉じるブロックを、メタデータの表として整形する。
  // 通常ドキュメント（水平線や見出しの「---」）を壊さないよう、厳密な条件でのみ検出する:
  //   1. ファイルの先頭が「---」だけの行で始まる
  //   2. それを閉じる「---」だけの行が存在する
  //   3. 中身がYAMLマッピング（key: value）として1件以上のキーを持つ
  // 上記すべてを満たさない場合はフロントマターとみなさず、元のテキストをそのまま使う。

  // クォートで囲まれた値の前後クォートを除去（前後の空白も除去）
  function stripFrontmatterQuotes(s) {
    const t = s.trim();
    if (t.length >= 2 &&
        ((t[0] === '"' && t[t.length - 1] === '"') ||
         (t[0] === "'" && t[t.length - 1] === "'"))) {
      return t.slice(1, -1);
    }
    return t;
  }

  // インデントベースの簡易YAMLパーサ（フロントマターの一般的な記法のみ対応）
  // 対応: スカラー（key: value）、リスト（key: 配下の "- item"）、ネストしたマップ。
  // 解釈できない行は安全にスキップする（誤動作で表示が壊れないことを優先）。
  function parseFrontmatterYaml(body) {
    // 空行・コメント行を除外し、各行のインデント量と内容を保持
    const lines = [];
    body.split(/\r?\n/).forEach(raw => {
      if (/^\s*$/.test(raw)) return;   // 空行
      if (/^\s*#/.test(raw)) return;   // コメント行
      const indent = raw.match(/^ */)[0].length;
      lines.push({ indent, content: raw.slice(indent) });
    });

    let pos = 0;
    let clean = true;   // すべての行をYAMLとして解釈できたか（誤検知防止に使用）

    // 指定インデント階層の key: value ペアを再帰的にパース
    function parseNodes(level) {
      const pairs = [];
      while (pos < lines.length && lines[pos].indent === level) {
        const content = lines[pos].content;
        // この階層でリスト項目が来た場合は呼び出し側に委ねる
        if (content === '-' || content.startsWith('- ')) break;
        // コロンの後は「行末」または「空白＋値」のみマッピングとして認める。
        // 「key:value」のようにコロン直後に空白が無い行はYAML的にはマッピングでは
        // ないため、通常の散文（例: 「http://...」を含む行）を誤検知しない。
        const m = content.match(/^([^:]+):(?:\s+(.*))?$/);
        if (!m) { clean = false; pos++; continue; }   // 解釈不能な行
        const key = m[1].trim();
        const inline = m[2] || '';
        pos++;
        if (inline !== '') {
          // 値が同じ行にある（スカラー）
          pairs.push({ key, value: { type: 'scalar', text: stripFrontmatterQuotes(inline) } });
          continue;
        }
        // 値が次行以降（子要素）にある場合
        if (pos < lines.length && lines[pos].indent > level) {
          const childLevel = lines[pos].indent;
          const childContent = lines[pos].content;
          if (childContent === '-' || childContent.startsWith('- ')) {
            // リスト
            const items = [];
            while (pos < lines.length &&
                   lines[pos].indent === childLevel &&
                   (lines[pos].content === '-' || lines[pos].content.startsWith('- '))) {
              const itemText = lines[pos].content === '-' ? '' : lines[pos].content.slice(2);
              items.push(stripFrontmatterQuotes(itemText));
              pos++;
            }
            pairs.push({ key, value: { type: 'list', items } });
          } else {
            // ネストしたマップ
            const childPairs = parseNodes(childLevel);
            pairs.push({ key, value: { type: 'map', pairs: childPairs } });
          }
        } else {
          // 値なし
          pairs.push({ key, value: { type: 'scalar', text: '' } });
        }
      }
      return pairs;
    }

    const pairs = parseNodes(0);
    // 未消費の行が残った場合も「解釈しきれなかった」とみなす
    // （インデント不整合・ブロックスカラー等を含む文書を誤って取り込まない）
    if (pos !== lines.length) clean = false;
    return { pairs, clean };
  }

  // パース結果のvalueを、エスケープ済みの安全なHTMLに変換
  function renderFrontmatterValue(value) {
    if (value.type === 'scalar') {
      return escapeHtml(value.text);
    }
    if (value.type === 'list') {
      if (value.items.length === 0) return '';
      return '<ul>' + value.items.map(it => '<li>' + escapeHtml(it) + '</li>').join('') + '</ul>';
    }
    if (value.type === 'map') {
      if (value.pairs.length === 0) return '';
      return '<table class="frontmatter-table">' +
        value.pairs.map(p => '<tr><th>' + escapeHtml(p.key) + '</th><td>' +
          renderFrontmatterValue(p.value) + '</td></tr>').join('') +
        '</table>';
    }
    return '';
  }

  // フロントマターを抽出してテーブルHTMLに変換する（検出できなければnullを返す）
  function extractFrontmatter(text) {
    // 先頭が「---」だけの行で始まり、「---」だけの行で閉じるブロックのみ対象
    const match = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
    if (!match) return null;

    const { pairs, clean } = parseFrontmatterYaml(match[1]);
    // 有効なキーが1件以上、かつブロック内の全行をYAMLとして解釈できた場合のみ
    // フロントマターとみなす。これにより、先頭が「---」の通常文書（散文や後方の
    // setext見出しの「---」を含む）を誤って取り込み、本文を消してしまう事故を防ぐ。
    if (!clean || pairs.length === 0) return null;

    const rows = pairs.map(p => '<tr><th>' + escapeHtml(p.key) + '</th><td>' +
      renderFrontmatterValue(p.value) + '</td></tr>').join('');
    // セキュリティ: 全テキストはescapeHtml済み。生成したテーブルもこの後DOMPurifyを通る。
    const html = '<table class="frontmatter-table">' + rows + '</table>\n';

    return { html, rest: text.slice(match[0].length) };
  }

  // 見出しテキストからスラッグ（ID）を生成する関数（github-slugger互換）
  function generateSlug(text) {
    // github-sluggerのアルゴリズムを参考に実装
    // 参考: https://github.com/Flet/github-slugger

    // textがundefinedまたはnullの場合は空文字列を返す
    if (!text) {
      return '';
    }

    return text
      .toLowerCase()
      .trim()
      // 制御文字を削除
      .replace(/[\x00-\x1f\x7f-\x9f]/g, '')
      // 特殊記号を削除（句読点、括弧、スラッシュ、コロンなど）
      // ただし、ハイフンとアンダースコアは保持
      .replace(/[!"#$%&'()*+,.\/:;<=>?@\[\\\]^`{|}~・（）「」『』【】]/g, '')
      // 複数の空白文字を1つのハイフンに
      .replace(/\s+/g, '-')
      // 連続するハイフンを1つに
      .replace(/-+/g, '-')
      // 先頭と末尾のハイフンを削除
      .replace(/^-+|-+$/g, '');
  }

  // marked.jsの設定（GFM対応）
  const renderer = new marked.Renderer();

  // 使用済みIDを追跡（重複ID対策）
  const usedIds = new Map();

  // 見出しのレンダラーをカスタマイズ
  renderer.heading = function(text, level, raw) {
    // marked.jsのバージョンによって引数の形式が異なる
    // v13以降: 第1引数がオブジェクトの場合がある
    let headingText, headingLevel, headingRaw;

    if (typeof text === 'object' && text !== null) {
      // オブジェクト形式（marked v13+）
      // インライントークン（リンクなど）をパースしてHTMLに変換
      headingText = this.parser.parseInline(text.tokens);
      headingLevel = text.depth;
      headingRaw = text.raw || text.text;
    } else {
      // 従来の形式（text は既にHTMLレンダリング済み）
      headingText = text;
      headingLevel = level;
      headingRaw = raw || text;
    }

    let slug = generateSlug(headingRaw);

    // 重複ID対策：同じIDが既に使われている場合は連番を付ける
    if (usedIds.has(slug)) {
      const count = usedIds.get(slug) + 1;
      usedIds.set(slug, count);
      slug = `${slug}-${count}`;
    } else {
      usedIds.set(slug, 0);
    }

    return `<h${headingLevel} id="${slug}">${headingText}</h${headingLevel}>\n`;
  };

  // Mermaidコードブロックのカウンター
  let mermaidCounter = 0;

  // コードブロックのレンダラーをカスタマイズ（Mermaid対応）
  const originalCode = renderer.code.bind(renderer);
  renderer.code = function(code, language) {
    // marked.jsのバージョンによって引数の形式が異なる
    let codeText, codeLang, isObjectForm;

    if (typeof code === 'object' && code !== null) {
      // オブジェクト形式（marked v13+）
      codeText = code.text;
      codeLang = code.lang || '';
      isObjectForm = true;
    } else {
      // 従来の形式
      codeText = code;
      codeLang = language || '';
      isObjectForm = false;
    }

    // Mermaidダイアグラムの場合は特別な処理
    if (codeLang === 'mermaid') {
      // mermaidクラスを持つdivとして出力（後でMermaidライブラリが描画）
      const escapedCode = escapeHtml(codeText);

      // ユニークなIDを生成してMapに元のコードを保存
      const mermaidId = `mermaid-source-${mermaidCounter}`;
      mermaidCodeMap.set(mermaidId, codeText);
      mermaidCounter++;

      return `<div class="mermaid" data-mermaid-id="${mermaidId}">${escapedCode}</div>\n`;
    }
    // それ以外は通常のコードブロック
    // オブジェクト形式の場合はそのまま渡す、従来形式の場合は個別の引数で渡す
    if (isObjectForm) {
      return originalCode.call(this, code, language);
    } else {
      return originalCode.call(this, codeText, codeLang);
    }
  };

  // 空行を 1 行分の高さで表示する（Notepad 風の空白行表示）
  renderer.space = function(token) {
    const raw = token && typeof token === 'object' ? token.raw : token;
    const newlines = (String(raw || '').match(/\n/g) || []).length;
    const blanks = Math.min(Math.max(newlines - 1, 1), 200);
    return '<div class="md-blank-line"></div>\n'.repeat(blanks);
  };

  // marked v12ではhooksを使う
  marked.use({
    renderer: renderer,
    gfm: true,
    breaks: true,
    headerIds: true,
    mangle: false,
    sanitize: false // 生のHTMLを通す（DOMPurifyでサニタイズ）
  });

  // highlight.jsを適用する postprocess（通常パースとトークン走査の両方で使う）
  const applyPostprocessHooks = (html) => {
    // DOMParserを使用してHTMLを安全にパース（CSP警告を回避）
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    // コードブロックを検索してハイライトを適用
    doc.body.querySelectorAll('pre code').forEach((block) => {
      // 言語クラスを取得
      const langMatch = block.className.match(/language-(\w+)/);
      if (langMatch) {
        const lang = langMatch[1];
        if (hljs.getLanguage(lang)) {
          try {
            const result = hljs.highlight(block.textContent, { language: lang });
            block.innerHTML = result.value;
            block.classList.add('hljs');
          } catch (err) {
            // エラー時はそのまま
          }
        }
      } else {
        // 言語指定なしの場合は自動検出
        try {
          const result = hljs.highlightAuto(block.textContent);
          block.innerHTML = result.value;
          block.classList.add('hljs');
        } catch (err) {
          // エラー時はそのまま
        }
      }
    });

    return doc.body.innerHTML;
  };

  marked.use({
    hooks: {
      postprocess(html) {
        return applyPostprocessHooks(html);
      }
    }
  });

  // 空行をプレビューにも表示する（Notepad 風）
  // トップレベルのトークン間にある空行数を数え、1 空行 = 1 つの .md-blank-line に置換する
  const renderMarkdownWithBlankLines = (source) => {
    const tokens = marked.lexer(source);
    const countNewlines = (text) => ((text || '').match(/\n/g) || []).length;
    const trailingNewlines = (text) => {
      const m = /\n+$/.exec(text || '');
      return m ? m[0].length : 0;
    };
    const out = [];
    let pendingNewlines = 0;
    let hasContent = false;
    const pushBlankLines = (count) => {
      const capped = Math.min(Math.max(count, 0), 200);
      for (let i = 0; i < capped; i++) {
        out.push({ type: 'space', raw: '\n\n' });
      }
    };
    tokens.forEach((tok) => {
      if (tok.type === 'space') {
        pendingNewlines += countNewlines(tok.raw);
        return;
      }
      if (!hasContent) {
        pushBlankLines(pendingNewlines);
        hasContent = true;
      } else {
        pushBlankLines(pendingNewlines - 1);
      }
      pendingNewlines = 0;
      out.push(tok);
      pendingNewlines = trailingNewlines(tok.raw);
    });
    pushBlankLines(hasContent ? pendingNewlines - 1 : pendingNewlines);
    return applyPostprocessHooks(marked.parser(out));
  };

  // Markdownをパース
  let rawHtml;
  try {
    rawHtml = renderMarkdownWithBlankLines(markdownText);
  } catch (error) {
    rawHtml = marked.parse(markdownText);
  }

  // フロントマターのテーブルを本文の先頭に差し込む（この後DOMPurifyでサニタイズされる）
  if (frontmatterHtml) {
    rawHtml = frontmatterHtml + rawHtml;
  }

  // DOMPurifyでサニタイズする前に、危険なタグをエスケープ（GitHub互換）
  // 以下のタグは削除ではなくエスケープして文字列表示
  const dangerousTags = ['script', 'iframe', 'object', 'embed', 'style', 'link',
                         'form', 'button', 'select', 'textarea', 'option'];

  dangerousTags.forEach(tag => {
    // 開始タグと終了タグの両方をエスケープ
    const openTagRegex = new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi');
    const closeTagRegex = new RegExp(`</${tag}>`, 'gi');

    rawHtml = rawHtml.replace(openTagRegex, function(match) {
      return escapeHtml(match);
    });
    rawHtml = rawHtml.replace(closeTagRegex, function(match) {
      return escapeHtml(match);
    });
  });

  // DOMPurifyでサニタイズ（XSS対策）

  // 削除される属性（イベントハンドラ）を記録するフック
  const removedAttributes = new Map();
  DOMPurify.addHook('uponSanitizeAttribute', function(node, data) {
    // イベントハンドラ属性（on*）が削除される場合
    if (data.attrName && data.attrName.match(/^on/i)) {
      // ノードのIDを生成（後で参照するため）
      if (!node.dataset.purifyId) {
        node.dataset.purifyId = 'node-' + Math.random().toString(36).substr(2, 9);
      }
      const nodeId = node.dataset.purifyId;

      if (!removedAttributes.has(nodeId)) {
        removedAttributes.set(nodeId, []);
      }
      removedAttributes.get(nodeId).push(`${data.attrName}="${data.attrValue}"`);
    }
  });

  // 外部リソースの処理フック
  DOMPurify.addHook('afterSanitizeAttributes', function(node) {
    // 削除されたイベントハンドラをコメントとして追加（デバッグ用）
    if (node.dataset && node.dataset.purifyId) {
      const nodeId = node.dataset.purifyId;
      if (removedAttributes.has(nodeId)) {
        // dataset.purifyIdを削除（不要な属性を残さない）
        delete node.dataset.purifyId;
      }
    }

    // style属性のセキュリティ検証
    if (node.hasAttribute && node.hasAttribute('style')) {
      const style = node.getAttribute('style');
      // セキュリティ: 危険なスタイルをブロック
      // javascript:, expression(), url(javascript:) などを含むstyleを削除
      if (style && (
        style.match(/javascript:/i) ||
        style.match(/expression\(/i) ||
        style.match(/behavior:/i) ||
        style.match(/binding:/i) ||
        style.match(/@import/i)
      )) {
        node.removeAttribute('style');
      }
    }

    // リンクの外部URLに警告を追加
    if (node.tagName === 'A') {
      const href = node.getAttribute('href');
      if (href && href.match(/^https?:\/\//i)) {
        // href値をエスケープしてtitle属性に設定（セキュリティ対策）
        node.setAttribute('title', chrome.i18n.getMessage('externalLink') + escapeHtml(href));
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
      // セキュリティ: 危険なdata:スキームをブロック
      if (href && href.match(/^data:/i)) {
        // data:image/* のみ許可（それ以外は削除）
        if (!href.match(/^data:image\//i)) {
          node.removeAttribute('href');
        }
      }
    }

    // 画像のdata:スキーム検証
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src');
      // セキュリティ: data:スキームは data:image/* のみ許可
      if (src && src.match(/^data:/i)) {
        if (!src.match(/^data:image\//i)) {
          node.removeAttribute('src');
        }
      }
    }

    // input要素はtype="checkbox"のみ許可（タスクリスト用）
    if (node.tagName === 'INPUT') {
      const type = node.getAttribute('type');
      if (type !== 'checkbox') {
        node.parentNode.removeChild(node);
      }
    }

    // details要素のイベントハンドラを削除（ontoggle等）
    if (node.tagName === 'DETAILS' || node.tagName === 'SUMMARY') {
      // イベントハンドラ属性を全て削除
      Array.from(node.attributes).forEach(attr => {
        if (attr.name.match(/^on/i)) {
          node.removeAttribute(attr.name);
        }
      });
    }
  });

  let htmlContent = DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'ul', 'ol', 'li',
                   'blockquote', 'code', 'pre', 'strong', 'em', 'b', 'i', 'img',
                   'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'div', 'span',
                   'br', 'hr', 'del', 's', 'ins', 'input',
                   'details', 'summary', 'kbd', 'mark', 'sub', 'sup',
                   'abbr', 'cite', 'q', 'time', 'dl', 'dt', 'dd', 'u', 'center'], // GitHub互換タグ
    ALLOWED_ATTR: ['href', 'src', 'alt', 'class', 'id', 'align', 'width', 'height',
                   'title', 'type', 'checked', 'disabled', 'target', 'rel',
                   'open', 'datetime', 'style', 'clear',
                   'colspan', 'rowspan', 'border', 'cellpadding', 'cellspacing',
                   'dir', 'lang', 'name', 'value', 'cite', 'abbr'], // GitHub互換属性
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    // 安全なプロトコルを明示的に許可（data:スキームを含む）
    ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|data|file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i
  });

  // フックをクリーンアップ
  DOMPurify.removeAllHooks();

  // 保護した数式ブロックを元に戻す（KaTeX有効時のみ）
  // セキュリティ: テキストノードとして復元することでXSSを防ぐ
  if (isKatexEnabled && (mathBlocks.length > 0 || disabledMathBlocks.length > 0)) {
    // DOMParserを使用してHTMLを安全にパース（画像読み込み警告を回避）
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlContent, 'text/html');

    // すべてのテキストノードを走査してプレースホルダーを探す（最適化版）
    const walker = document.createTreeWalker(
      doc.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: function(node) {
          // プレースホルダーを含むノードのみ処理（高速化）
          return node.nodeValue && (node.nodeValue.includes('MATH_BLOCK_') || node.nodeValue.includes('DISABLED_MATH_'))
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP;
        }
      }
    );

    const nodesToReplace = [];
    let node;
    while (node = walker.nextNode()) {
      nodesToReplace.push(node);
    }

    // プレースホルダーを数式に置き換え（テキストノードとして安全に設定）
    nodesToReplace.forEach(textNode => {
      let text = textNode.nodeValue;
      // 有効な数式ブロックを復元
      text = text.replace(/MATH_BLOCK_(\d+)_PLACEHOLDER/g, function(match, index) {
        // テキストノードのnodeValueとして設定することで、HTMLとして解釈されない
        return mathBlocks[parseInt(index, 10)];
      });
      // 無効な数式ブロック（英数字なし）を復元
      text = text.replace(/DISABLED_MATH_(\d+)_PLACEHOLDER/g, function(match, index) {
        // 元の形式に戻すが、KaTeXが認識しないようにゼロ幅スペース（U+200B）を挿入
        const original = disabledMathBlocks[parseInt(index, 10)];
        // \[...\] → \​[...\​] (バックスラッシュと括弧の間にゼロ幅スペース)
        // \(...\) → \​(...\​)
        // $$...$$ → $​$...$​$
        // 各数式記法に応じてゼロ幅スペースを挿入
        if (original.startsWith('\\[')) {
          // \[...\] → \​[...\​]
          return original.replace(/^\\\[/, '\\\u200B[').replace(/\\\]$/, '\\\u200B]');
        } else if (original.startsWith('\\(')) {
          // \(...\) → \​(...\​)
          return original.replace(/^\\\(/, '\\\u200B(').replace(/\\\)$/, '\\\u200B)');
        } else if (original.startsWith('$$')) {
          // $$...$$ → $​$...$​$
          return original.replace(/^\$\$/, '$\u200B$').replace(/\$\$$/, '$\u200B$');
        }
        return original;
      });
      textNode.nodeValue = text;
    });

    htmlContent = doc.body.innerHTML;
  }

  // TOC（目次）を生成
  // 見出しレベルに応じたツリー構造で出力し、項目ごとの折りたたみ・サイドバー三态に対応する
  function generateTOC(html) {
    // 注意: ここで渡されるhtmlは既にDOMPurifyでサニタイズ済み
    // DOMParserを使用してHTMLを安全にパース（画像読み込み警告を回避）
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const headings = doc.body.querySelectorAll('h1, h2, h3, h4, h5, h6');

    // i18nラベル（エクスポートHTMLでも使えるようdata属性にも埋め込む）
    const msg = (key, fallback) => {
      try {
        const value = chrome.i18n.getMessage(key);
        return value || fallback;
      } catch (error) {
        return fallback;
      }
    };
    const labels = {
      collapse: msg('tocCollapse', '收起目录'),
      expand: msg('tocExpand', '展开目录'),
      toggle: msg('tocToggleSection', '折叠/展开此章节'),
      float: msg('tocFloat', '悬浮显示目录'),
      dock: msg('tocDock', '停靠回侧栏'),
      pin: msg('tocPin', '固定展开悬浮目录'),
      unpin: msg('tocUnpin', '取消固定（悬停展开）'),
      resize: msg('tocResize', '拖动调整宽度，双击恢复自动宽度'),
      empty: msg('tocEmpty', '暂无目录')
    };

    // 折りたたみ状態をlocalStorageから復元（グローバル記憶）
    let collapsedIds = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem('markdown-toc-collapsed') || '[]');
      if (Array.isArray(saved)) {
        collapsedIds = new Set(saved.filter(id => typeof id === 'string'));
      }
    } catch (error) {
      collapsedIds = new Set();
    }

    // 見出しにIDを設定
    headings.forEach((heading, index) => {
      if (!heading.id) {
        heading.id = `heading-${index}`;
      }
    });

    // 見出しリストをレベルに応じたツリーへ変換（スタック方式）
    const root = { level: 0, children: [] };
    const stack = [root];
    headings.forEach((heading) => {
      const level = parseInt(heading.tagName.substring(1), 10);
      const node = {
        level,
        id: heading.id,
        text: heading.textContent,
        children: []
      };
      while (stack.length > 1 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    });

    const renderNodes = (nodes, depth) => {
      let listHtml = '';
      nodes.forEach((node) => {
        const hasChildren = node.children.length > 0;
        const isCollapsed = hasChildren && collapsedIds.has(node.id);
        const escapedText = escapeHtml(node.text);
        // ルート階層は従来通りレベルに応じた左インデントを維持
        const indent = depth === 0 ? ` style="margin-left: ${(node.level - 1) * 20}px;"` : '';
        let rowHtml = '<div class="toc-row">';
        if (hasChildren) {
          rowHtml += `<button class="toc-toggle" type="button" aria-expanded="${isCollapsed ? 'false' : 'true'}" aria-label="${escapeHtml(labels.toggle)}">▾</button>`;
        } else {
          // 葉項目も兄弟とタイトル位置を揃えるためのスペーサー
          rowHtml += '<span class="toc-toggle-spacer" aria-hidden="true"></span>';
        }
        // タイトルクリックで折りたたみ＋アンカー移動
        rowHtml += `<a href="#${node.id}">${escapedText}</a>`;
        rowHtml += '</div>';

        let childrenHtml = '';
        if (hasChildren) {
          const gap = Math.max(1, node.children[0].level - node.level);
          const paddingLeft = 16 + (gap - 1) * 20;
          childrenHtml = `<ul class="toc-sublist" style="padding-left: ${paddingLeft}px;">${renderNodes(node.children, depth + 1)}</ul>`;
        }

        const classes = 'toc-item' + (hasChildren ? ' has-children' : '') + (isCollapsed ? ' collapsed' : '');
        listHtml += `<li class="${classes}" data-target="${node.id}"${indent}>${rowHtml}${childrenHtml}</li>`;
      });
      return listHtml;
    };

    const navAttrs = [
      `data-label-collapse="${escapeHtml(labels.collapse)}"`,
      `data-label-expand="${escapeHtml(labels.expand)}"`,
      `data-label-toggle="${escapeHtml(labels.toggle)}"`,
      `data-label-float="${escapeHtml(labels.float)}"`,
      `data-label-dock="${escapeHtml(labels.dock)}"`,
      `data-label-pin="${escapeHtml(labels.pin)}"`,
      `data-label-unpin="${escapeHtml(labels.unpin)}"`,
      `data-label-resize="${escapeHtml(labels.resize)}"`
    ].join(' ');

    const tocTitle = escapeHtml(msg('toc', '目录'));
    // 标题が無い文書でもサイドバーの折りたたみ・三态制御が動くよう、空のTOCシェルを返す
    const tocBodyHtml = root.children.length
      ? `<ul class="toc-list">${renderNodes(root.children, 0)}</ul>`
      : `<div class="toc-empty" data-label-empty="${escapeHtml(labels.empty)}">${escapeHtml(labels.empty)}</div>`;
    const tocHtml = `<nav class="toc">`
      + `<div class="toc-header" ${navAttrs}>`
      + `<h2 class="toc-title" role="button" tabindex="0" title="${escapeHtml(labels.collapse)}">${tocTitle}</h2>`
      + '<div class="toc-actions">'
      + `<button class="toc-action-btn toc-float-btn" type="button" title="${escapeHtml(labels.float)}" aria-label="${escapeHtml(labels.float)}">⧉</button>`
      + `<button class="toc-action-btn toc-pin-btn" type="button" style="display: none;" title="${escapeHtml(labels.pin)}" aria-label="${escapeHtml(labels.pin)}">📌</button>`
      + `<button class="toc-action-btn toc-collapse-btn" type="button" title="${escapeHtml(labels.collapse)}" aria-label="${escapeHtml(labels.collapse)}">«</button>`
      + '</div>'
      + '</div>'
      + tocBodyHtml
      + '</nav>';

    // TOCとコンテンツを別々に返す
    return {
      toc: tocHtml,
      content: doc.body.innerHTML
    };
  }

  // 画像をBase64に変換する関数（Background Scriptを使用・並列処理）
  async function convertImagesToBase64() {
    const images = document.querySelectorAll('.markdown-body img');
    const uniqueSources = new Set();
    const imageArray = [];

    // 重複を除外してユニークなsrcのみ処理
    images.forEach(img => {
      const src = img.getAttribute('src');
      if (src && !uniqueSources.has(src)) {
        uniqueSources.add(src);
        imageArray.push({ src, absoluteUrl: img.src });
      }
    });

    // 各画像の変換処理を並列実行
    const promises = imageArray.map(async ({ src, absoluteUrl }) => {
      try {
        // data:スキームの場合はそのまま使用
        if (src.startsWith('data:')) {
          return { src, base64: src };
        }

        // http/httpsまたはfile://画像をBackground Service Workerで取得（CORS回避）
        // リモート画像のサイズ制限: 20MB
        const response = await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage(
            {
              type: 'CONVERT_IMAGE_TO_BASE64',
              imageUrl: src.startsWith('http://') || src.startsWith('https://') ? src : absoluteUrl
            },
            (response) => {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
              } else {
                resolve(response);
              }
            }
          );
        });

        if (response.success) {
          // リモート画像の場合はサイズチェック（20MB制限）
          if (src.startsWith('http://') || src.startsWith('https://')) {
            const base64Size = response.base64.length * 0.75; // デコード後のサイズ推定
            const MAX_REMOTE_IMAGE_SIZE = 20 * 1024 * 1024; // 20MB

            if (base64Size > MAX_REMOTE_IMAGE_SIZE) {
              console.warn(`リモート画像が大きすぎます（推定${(base64Size / 1024 / 1024).toFixed(2)}MB > 20MB）: ${src} - URLのまま保持します`);
              return { src, base64: src };
            }
          }
          return { src, base64: response.base64 };
        } else {
          console.warn(`画像の変換に失敗しました: ${src}`, response.error);
          return { src, base64: src };
        }
      } catch (error) {
        console.warn(`画像処理中にエラーが発生しました: ${src}`, error);
        return { src, base64: src };
      }
    });

    // すべての画像を並列処理（Promise.allSettledで一部失敗しても継続）
    const results = await Promise.allSettled(promises);

    // 結果をMapに格納
    const imageMap = new Map();
    results.forEach(result => {
      if (result.status === 'fulfilled' && result.value) {
        imageMap.set(result.value.src, result.value.base64);
      }
    });

    return imageMap;
  }

  // HTMLを整形する関数（視認性向上のため）
  function formatHTML(html) {
    // js-beautifyを使用してHTMLを整形
    // html_beautifyはlibs/beautify-html.min.jsから提供される
    if (typeof html_beautify !== 'undefined') {
      return html_beautify(html, {
        indent_size: 2,              // インデントサイズ: 2スペース
        indent_char: ' ',            // インデント文字: スペース
        max_preserve_newlines: 1,    // 連続改行の最大数: 1
        preserve_newlines: true,     // 改行を保持
        indent_inner_html: true,     // <head>と<body>の内側もインデント
        wrap_line_length: 0,         // 行の折り返しなし
        end_with_newline: false,     // 末尾に改行を追加しない
        unformatted: ['code', 'pre', 'textarea'], // 整形しないタグ
        content_unformatted: ['pre', 'textarea'], // 内容を整形しないタグ
        extra_liners: []             // 追加の改行を入れないタグ
      });
    }

    // フォールバック（js-beautifyが利用できない場合）
    return html;
  }

  // スタンドアロンHTMLを生成する関数（エクスポート用）
  async function generateExportHTML(currentKatexEnabled, imageMap) {
    // KaTeX CSSを読み込んでフォントパスをCDN URLに修正（オフライン対応・フォントはCDN）
    let katexCSS = '';
    if (currentKatexEnabled) {
      try {
        const katexCssUrl = chrome.runtime.getURL('libs/katex.min.css');
        const response = await fetch(katexCssUrl);
        let css = await response.text();

        // CSS内のフォントパスを絶対URL（CDN）に置換
        // 例: url(fonts/KaTeX_Main-Regular.woff2) → url(https://cdn.jsdelivr.net/npm/katex@0.16.47/dist/fonts/KaTeX_Main-Regular.woff2)
        css = css.replace(/url\(fonts\//g, 'url(https://cdn.jsdelivr.net/npm/katex@0.16.47/dist/fonts/');

        katexCSS = css;
      } catch (error) {
        console.warn('KaTeX CSSの読み込みに失敗しました:', error);
      }
    }

    // Mermaidダイアグラムの中にガントチャートが含まれているかチェック
    // レンダリング済みのSVGの属性で厳密に判定（aria-roledescription="gantt"）
    const mermaidSvgs = document.querySelectorAll('.markdown-body .mermaid svg');
    const hasGanttChart = Array.from(mermaidSvgs).some(svg => {
      return svg.getAttribute('aria-roledescription') === 'gantt';
    });

    // Mermaid.jsを読み込んでエクスポートHTMLに埋め込み（ガントチャートがある場合のみ）
    let mermaidJS = '';
    if (hasGanttChart) {
      try {
        const mermaidJsUrl = chrome.runtime.getURL('libs/mermaid.min.js');
        const response = await fetch(mermaidJsUrl);
        mermaidJS = await response.text();
      } catch (error) {
        console.warn('Mermaid.jsの読み込みに失敗しました:', error);
      }
    }
    // セキュリティ: 既にレンダリング済みのHTMLコンテンツを使用
    // Markdownを再パースすると、数式内のXSS攻撃を防ぐのが困難になるため
    let renderedContent = document.querySelector('.markdown-body').innerHTML;
    let tocContent = document.querySelector('.sidebar .toc').innerHTML;

    // セキュリティ: エクスポート前に再度サニタイズ（二重防御）
    // DOMPurifyで危険なdata:スキームなどを再度チェック
    // DOMParserを使用してHTMLを安全にパース（画像読み込み警告を回避）
    const parser = new DOMParser();
    const doc = parser.parseFromString(renderedContent, 'text/html');

    // 実際にKaTeX要素が存在するかチェック
    const katexElements = doc.body.querySelectorAll('.katex');
    const hasKatexElements = katexElements.length > 0 && katexCSS !== '';

    // 実際にMermaid要素が存在するかチェック
    const mermaidElements = doc.body.querySelectorAll('.mermaid');
    const hasMermaidElements = mermaidElements.length > 0;

    // 危険なdata:スキームを持つ画像を削除
    doc.body.querySelectorAll('img[src^="data:"]').forEach(img => {
      const src = img.getAttribute('src');
      if (src && !src.match(/^data:image\//i)) {
        img.removeAttribute('src');
      }
    });

    // 危険なdata:スキームを持つリンクを削除
    doc.body.querySelectorAll('a[href^="data:"]').forEach(a => {
      const href = a.getAttribute('href');
      if (href && !href.match(/^data:image\//i)) {
        a.removeAttribute('href');
      }
    });

    // MermaidのSVGをそのまま保存し、元のコードもdata-mermaid-code属性に保存
    // CDN読み込み成功時: 再描画、失敗時: 保存済みSVGを使用（オフライン対応）
    const mermaidDivs = doc.body.querySelectorAll('.mermaid');
    const mermaidCodes = Array.from(mermaidCodeMap.values());

    mermaidDivs.forEach((mermaidDiv, index) => {
      if (index < mermaidCodes.length) {
        const code = mermaidCodes[index];

        // 元のMermaidコードをdata-mermaid-code属性に保存（オンライン時の再描画用）
        mermaidDiv.setAttribute('data-mermaid-code', code);

        // SVGはそのまま残す（オフライン時のフォールバック用）
        // innerHTML = '' や textContent = code は実行しない

        // 不要な属性は削除
        mermaidDiv.removeAttribute('data-mermaid-id');
      }
    });

    renderedContent = doc.body.innerHTML;

    // HTMLを整形して視認性を向上（エクスポートファイルのデバッグ用）
    renderedContent = formatHTML(renderedContent);
    tocContent = formatHTML(tocContent);

    // ファイル名を取得（拡張子なし）
    const fileName = decodedPath.split('/').pop().replace(/\.(md|markdown|mkdn)$/i, '');

    // カスタム右クリックメニュー用ラベル（エクスポートHTMLにも埋め込む）
    const exportMsg = (key, fallback) => {
      try {
        const value = chrome.i18n.getMessage(key);
        return value || fallback;
      } catch (error) {
        return fallback;
      }
    };
    const ctxLabels = {
      copy: exportMsg('ctxCopy', '复制'),
      selectAll: exportMsg('ctxSelectAll', '全选'),
      showToc: exportMsg('ctxShowToc', '显示目录'),
      tocDocked: exportMsg('ctxTocDocked', '停靠侧栏'),
      tocFloatingPinned: exportMsg('ctxTocFloatingPinned', '悬浮固定'),
      tocFloatingHover: exportMsg('ctxTocFloatingHover', '悬浮跟随'),
      tocCollapsed: exportMsg('ctxTocCollapsed', '收起目录'),
      print: exportMsg('ctxPrint', '打印'),
      exportHtml: exportMsg('ctxExportHtml', '导出为 HTML'),
      katex: exportMsg('ctxKatex', 'TeX 数学公式'),
      themeToDark: exportMsg('ctxThemeToDark', '切换深色模式'),
      themeToLight: exportMsg('ctxThemeToLight', '切换浅色模式')
    };

    // エクスポート用HTMLテンプレート
    // CDNからライブラリを読み込み、完全なスタンドアロンHTMLとして動作
    const exportHTML = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'self'; img-src data: https: http:; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net; script-src 'unsafe-inline' https://cdn.jsdelivr.net; object-src 'none'; base-uri 'none'; form-action 'none';">
  <title>${escapeHtml(fileName)} - Markdown Preview</title>

  <!-- KaTeX CSS (埋め込み・フォントはCDNから読み込み) - 数式が存在する場合のみ -->
  ${hasKatexElements ? '<style>' + katexCSS + '</style>' : ''}

  <!-- Mermaid JS (埋め込み・完全オフライン対応) - ガントチャートが存在する場合のみ -->
  ${hasGanttChart && mermaidJS ? '<script>' + mermaidJS + '</script>' : ''}

  <style>
    /* GitHub Markdown Style */
    .markdown-body {
      -ms-text-size-adjust: 100%;
      -webkit-text-size-adjust: 100%;
      margin: 0;
      color: #24292f;
      background-color: #ffffff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji";
      font-size: 16px;
      line-height: 1.5;
      word-wrap: break-word;
    }
    .markdown-body a {
      background-color: transparent;
      color: #0969da;
      text-decoration: none;
    }
    .markdown-body a:hover {
      text-decoration: underline;
    }
    .markdown-body strong {
      font-weight: 600;
    }
    .markdown-body h1,
    .markdown-body h2,
    .markdown-body h3,
    .markdown-body h4,
    .markdown-body h5,
    .markdown-body h6 {
      margin-top: 24px;
      margin-bottom: 16px;
      font-weight: 600;
      line-height: 1.25;
    }
    .markdown-body h1 {
      font-size: 2em;
      border-bottom: 1px solid #d0d7de;
      padding-bottom: 0.3em;
      margin-top: 0;
    }
    .markdown-body h2 {
      font-size: 1.5em;
      border-bottom: 1px solid #d0d7de;
      padding-bottom: 0.3em;
    }
    .markdown-body h3 {
      font-size: 1.25em;
    }
    .markdown-body h4 {
      font-size: 1em;
    }
    .markdown-body h5 {
      font-size: 0.875em;
    }
    .markdown-body h6 {
      font-size: 0.85em;
      color: #57606a;
    }
    .markdown-body p {
      margin-top: 0;
      margin-bottom: 16px;
    }
    .markdown-body p + p {
      margin-top: 16px;
    }
    /* ソースの空行を 1 行分の高さで表示する（Notepad 風） */
    .markdown-body .md-blank-line {
      height: 1.5em;
      margin: 0;
      padding: 0;
      border: 0;
    }
    .markdown-body > *:has(+ .md-blank-line) {
      margin-bottom: 0;
    }
    .markdown-body > .md-blank-line + * {
      margin-top: 0;
    }
    .markdown-body blockquote {
      margin: 0;
      padding: 0 1em;
      color: #57606a;
      border-left: 0.25em solid #d0d7de;
    }
    .markdown-body ul,
    .markdown-body ol {
      margin-top: 0;
      margin-bottom: 0;
      padding-left: 2em;
    }
    .markdown-body ul ul,
    .markdown-body ul ol,
    .markdown-body ol ol,
    .markdown-body ol ul {
      margin-top: 0;
      margin-bottom: 0;
    }
    .markdown-body li {
      margin-bottom: 0.25em;
    }
    .markdown-body li > p {
      margin-top: 16px;
    }
    .markdown-body li + li {
      margin-top: 0.25em;
    }
    .markdown-body code {
      padding: 0.2em 0.4em;
      margin: 0;
      font-size: 85%;
      background-color: rgba(175, 184, 193, 0.2);
      border-radius: 6px;
      font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
      vertical-align: baseline;
    }
    .markdown-body del {
      text-decoration: line-through;
    }
    .markdown-body pre {
      padding: 16px;
      overflow: auto;
      font-size: 85%;
      line-height: 1.45;
      background-color: #f6f8fa;
      border-radius: 6px;
      margin-top: 0;
      margin-bottom: 16px;
    }
    .markdown-body pre code {
      display: inline;
      padding: 0;
      margin: 0;
      overflow: visible;
      line-height: inherit;
      word-wrap: normal;
      background-color: transparent;
      border: 0;
      font-size: 100%;
    }
    .markdown-body table {
      border-spacing: 0;
      border-collapse: collapse;
      display: block;
      width: max-content;
      max-width: 100%;
      overflow: auto;
      margin-top: 0;
      margin-bottom: 16px;
    }
    .markdown-body table th {
      font-weight: 600;
      padding: 6px 13px;
      border: 1px solid #d0d7de;
      background-color: #f6f8fa;
    }
    .markdown-body table td {
      padding: 6px 13px;
      border: 1px solid #d0d7de;
    }
    .markdown-body table tr {
      background-color: #ffffff;
      border-top: 1px solid #d0d7de;
    }
    .markdown-body table tr:nth-child(2n) {
      background-color: #f6f8fa;
    }
    /* YAMLフロントマター表示用テーブル（GitHub互換） */
    .markdown-body .frontmatter-table th {
      text-align: left;
      vertical-align: top;
      white-space: nowrap;
    }
    .markdown-body .frontmatter-table td > ul {
      margin: 0;
      padding-left: 1.2em;
    }
    .markdown-body .frontmatter-table table {
      margin: 0;
    }
    .markdown-body img {
      max-width: 100%;
      box-sizing: content-box;
      background-color: #ffffff;
    }
    .markdown-body hr {
      height: 0.25em;
      padding: 0;
      margin: 24px 0;
      background-color: #d0d7de;
      border: 0;
    }
    .markdown-body input[type="checkbox"] {
      margin: 0 0.5em 0.25em -1.6em;
      vertical-align: middle;
      width: 16px;
      height: 16px;
      cursor: pointer;
      appearance: none;
      -webkit-appearance: none;
      border: 1px solid #d0d7de;
      border-radius: 3px;
      background-color: #ffffff;
      position: relative;
    }
    .markdown-body input[type="checkbox"]:checked {
      background-color: #0969da;
      border-color: #0969da;
    }
    .markdown-body input[type="checkbox"]:checked::after {
      content: '';
      position: absolute;
      left: 4px;
      top: 1px;
      width: 5px;
      height: 9px;
      border: solid white;
      border-width: 0 2px 2px 0;
      transform: rotate(45deg);
    }
    .markdown-body input[type="checkbox"]:hover {
      border-color: #0969da;
    }
    .markdown-body ul.task-list {
      list-style-type: none;
      padding-left: 1.5em;
    }
    .markdown-body .task-list-item {
      list-style-type: none;
    }
    .markdown-body .task-list-item input {
      margin: 0 0.5em 0.25em -1.6em;
      vertical-align: middle;
    }
    .markdown-body .hljs {
      background-color: #f6f8fa !important;
      padding: 0;
    }
    .hljs,
    .hljs *,
    .hljs span,
    .hljs > *,
    pre code.hljs,
    pre code.hljs *,
    code.hljs,
    code.hljs *,
    .hljs [class*="hljs-"] {
      background-color: transparent !important;
      background-image: none !important;
    }
    .mermaid {
      display: block;
      margin: 16px auto;
      padding: 48px;
      background-color: #ffffff;
      border-radius: 6px;
      overflow: visible;
      text-align: center;
    }
    .mermaid svg {
      max-width: 100%;
      height: auto;
      display: inline-block;
    }
    /* KaTeX数式のスタイル（CDNのkatex.min.cssから提供される） */
    body {
      margin: 0;
      padding: 0;
      background-color: #ffffff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif;
      display: flex;
    }
    .sidebar {
      position: fixed;
      left: 0;
      top: 0;
      width: 280px;
      height: 100vh;
      overflow-y: auto;
      overflow-x: hidden;
      background-color: #f6f8fa;
      border-right: 1px solid #d0d7de;
      padding: 20px;
      box-sizing: border-box;
    }
    .resize-handle {
      position: fixed;
      left: 280px;
      top: 0;
      width: 8px;
      margin-left: -4px;
      height: 100vh;
      background-color: transparent;
      cursor: col-resize;
      z-index: 1350;
      transition: background-color 0.2s;
    }
    .resize-handle::after {
      content: "";
      position: absolute;
      top: 0;
      bottom: 0;
      left: 3px;
      width: 2px;
      background-color: transparent;
      transition: background-color 0.2s;
    }
    .resize-handle:hover::after {
      background-color: #0969da;
    }
    .resize-handle.dragging::after {
      background-color: #0969da;
    }
    .main-content {
      margin-left: 280px;
      flex: 1;
      padding: 45px;
      max-width: calc(100% - 280px);
      box-sizing: border-box;
    }
    .toc {
      background-color: transparent;
      border: none;
      border-radius: 0;
      padding: 0;
      margin: 0;
    }
    .toc-title {
      margin: 0 0 8px 0;
      font-size: 18px;
      font-weight: 600;
      color: #24292f;
    }
    .toc-list {
      list-style: none;
      padding-left: 0;
      margin: 0;
    }
    .toc-list ul {
      list-style: none;
      padding-left: 20px;
      margin: 4px 0;
    }
    .toc-list li {
      margin: 4px 0;
    }
    .toc-list a {
      color: #0969da;
      text-decoration: none;
      line-height: 1.5;
      font-size: 14px;
      display: block;
      padding: 4px 8px;
      border-radius: 3px;
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .toc-list a:hover {
      text-decoration: underline;
      background-color: rgba(9, 105, 218, 0.1);
    }
    /* ディレクトリ（TOC）折りたたみ・三态サイドバー用スタイル */
    .sidebar {
      transition: transform 0.22s ease, box-shadow 0.22s ease, visibility 0.22s ease;
      z-index: 1100;
    }
    .toc-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }
    .toc-header .toc-title {
      margin: 0;
      cursor: pointer;
      user-select: none;
      border-radius: 4px;
      padding: 2px 4px;
      flex: 1;
      min-width: 0;
    }
    .toc-header .toc-title:hover {
      background-color: rgba(9, 105, 218, 0.1);
    }
    .toc-actions {
      display: flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }
    .toc-action-btn {
      width: 26px;
      height: 26px;
      padding: 0;
      border: none;
      border-radius: 4px;
      background-color: transparent;
      color: #57606a;
      font-size: 14px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .toc-action-btn:hover {
      background-color: rgba(9, 105, 218, 0.12);
      color: #0969da;
    }
    .toc-row {
      display: flex;
      align-items: flex-start;
      gap: 2px;
      min-width: 0;
    }
    .toc-toggle,
    .toc-toggle-spacer {
      flex-shrink: 0;
      width: 20px;
      height: 26px;
      padding: 0;
      margin: 0;
      box-sizing: border-box;
    }
    .toc-toggle {
      border: none;
      border-radius: 4px;
      background-color: transparent;
      color: #57606a;
      font-size: 12px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.15s ease, background-color 0.15s ease;
    }
    .toc-toggle:hover {
      background-color: rgba(9, 105, 218, 0.12);
    }
    .toc-item.collapsed > .toc-row > .toc-toggle {
      transform: rotate(-90deg);
    }
    .toc-item.collapsed > .toc-sublist {
      display: none;
    }
    .toc-list a {
      flex: 1;
      min-width: 0;
      padding: 4px 6px;
    }
    .toc-sublist {
      list-style: none;
      margin: 2px 0 0 0;
      padding-left: 16px;
    }
    .toc-sublist .toc-item {
      margin: 2px 0;
    }
    .toc-empty {
      margin: 4px 0 0 0;
      padding: 6px 4px;
      font-size: 13px;
      line-height: 1.5;
      color: #6e7781;
    }
    /* 收起状态 */
    body[data-sidebar-mode="collapsed"] .sidebar {
      transform: translateX(-100%);
      visibility: hidden;
      pointer-events: none;
      box-shadow: none;
    }
    body[data-sidebar-mode="collapsed"] .resize-handle {
      display: none;
    }
    /* 悬浮持久状态：覆盖正文、不挤压布局 */
    body[data-sidebar-mode="floating"] .sidebar {
      z-index: 1200;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
    }
    body[data-sidebar-mode="floating"]:not(.floating-open) .sidebar {
      transform: translateX(-100%);
      visibility: hidden;
      pointer-events: none;
    }
    body[data-sidebar-mode="floating"].floating-open .sidebar {
      transform: translateX(0);
      visibility: visible;
    }
    body[data-sidebar-mode="floating"]:not(.floating-open) .resize-handle {
      display: none;
    }
    /* 目录唤出按钮：鼠标靠近左上角一定距离时显示，移开自动隐藏 */
    .toc-launcher {
      position: fixed;
      top: 20px;
      left: 20px;
      z-index: 1300;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background-color: #f6f8fa;
      color: #24292f;
      font-size: 18px;
      cursor: pointer;
      display: none;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translateY(-6px) scale(0.92);
      transition: opacity 0.18s ease, transform 0.18s ease, visibility 0.18s ease, box-shadow 0.2s ease;
    }
    body[data-sidebar-mode="collapsed"] .toc-launcher,
    body[data-sidebar-mode="floating"]:not(.floating-open) .toc-launcher {
      display: flex;
    }
    body.launcher-visible[data-sidebar-mode="collapsed"] .toc-launcher,
    body.launcher-visible[data-sidebar-mode="floating"]:not(.floating-open) .toc-launcher {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translateY(0) scale(1);
    }
    body.launcher-visible[data-sidebar-mode="collapsed"] .toc-launcher:hover,
    body.launcher-visible[data-sidebar-mode="floating"]:not(.floating-open) .toc-launcher:hover {
      transform: translateY(0) scale(1.08);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    @media (hover: none) {
      body[data-sidebar-mode="collapsed"] .toc-launcher,
      body[data-sidebar-mode="floating"]:not(.floating-open) .toc-launcher {
        opacity: 1;
        visibility: visible;
        pointer-events: auto;
        transform: none;
      }
    }
    /* 自定义右键菜单（替代浏览器原生菜单） */
    .ctx-menu,
    .ctx-submenu {
      position: fixed;
      z-index: 3000;
      min-width: 188px;
      padding: 6px;
      border: 1px solid #d0d7de;
      border-radius: 10px;
      background-color: #ffffff;
      color: #24292f;
      box-shadow: 0 8px 24px rgba(31, 35, 40, 0.18), 0 2px 6px rgba(31, 35, 40, 0.12);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji";
      font-size: 13px;
      line-height: 1.4;
      user-select: none;
      box-sizing: border-box;
    }
    .ctx-menu[hidden] {
      display: none;
    }
    .ctx-item {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      box-sizing: border-box;
      padding: 7px 10px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
      white-space: nowrap;
    }
    .ctx-item:hover,
    .ctx-item:focus-visible {
      background-color: rgba(9, 105, 218, 0.1);
      color: #0969da;
      outline: none;
    }
    .ctx-item.disabled {
      opacity: 0.45;
      cursor: default;
    }
    .ctx-item.disabled:hover {
      background-color: transparent;
      color: inherit;
    }
    .ctx-icon,
    .ctx-check {
      width: 16px;
      text-align: center;
      flex-shrink: 0;
      font-size: 13px;
    }
    .ctx-icon {
      opacity: 0.85;
    }
    .ctx-check {
      color: #0969da;
      visibility: hidden;
    }
    .ctx-check-item.active .ctx-check,
    .ctx-toggle-item.active .ctx-check {
      visibility: visible;
    }
    .ctx-label {
      flex: 1;
    }
    .ctx-arrow {
      flex-shrink: 0;
      font-size: 11px;
      opacity: 0.6;
    }
    .ctx-sep {
      height: 1px;
      margin: 5px 4px;
      background-color: #d0d7de;
    }
    .ctx-group {
      position: relative;
    }
    .ctx-submenu {
      display: block;
      position: absolute;
      left: calc(100% + 10px);
      top: -6px;
      z-index: 3001;
      min-width: 178px;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translateX(-4px);
      transition: opacity 0.14s ease, transform 0.14s ease, visibility 0s linear 0.14s;
    }
    .ctx-group.open > .ctx-submenu {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translateX(0);
      transition: opacity 0.14s ease, transform 0.14s ease, visibility 0s linear 0s;
    }
    /* 子菜单透明桥接区：覆盖主菜单与子菜单之间的间隙，避免鼠标经过时误收起 */
    .ctx-submenu::before {
      content: "";
      position: absolute;
      top: 0;
      bottom: 0;
      left: -16px;
      width: 16px;
    }
    .ctx-submenu.flip {
      left: auto;
      right: calc(100% + 10px);
      transform: translateX(4px);
    }
    .ctx-submenu.flip::before {
      left: auto;
      right: -16px;
    }
    .print-button {
      position: fixed;
      top: 20px;
      right: 70px;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background-color: #f6f8fa;
      color: #24292f;
      cursor: pointer;
      font-size: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
      transition: all 0.3s ease;
      z-index: 1001;
    }
    .print-button:hover {
      transform: scale(1.1);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    .theme-toggle {
      position: fixed;
      top: 20px;
      right: 20px;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background-color: #f6f8fa;
      color: #24292f;
      cursor: pointer;
      font-size: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
      transition: all 0.3s ease;
      z-index: 1001;
    }
    .theme-toggle:hover {
      transform: scale(1.1);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    /* ダークモード用スタイル */
    body[data-theme="dark"] {
      background-color: #0d1117;
    }
    body[data-theme="dark"] .markdown-body {
      color: #c9d1d9;
      background-color: #0d1117;
    }
    body[data-theme="dark"] .markdown-body a {
      color: #58a6ff;
    }
    body[data-theme="dark"] .markdown-body h1,
    body[data-theme="dark"] .markdown-body h2 {
      border-bottom-color: #21262d;
    }
    body[data-theme="dark"] .markdown-body h6 {
      color: #8b949e;
    }
    body[data-theme="dark"] .markdown-body blockquote {
      color: #8b949e;
      border-left-color: #3b434b;
    }
    body[data-theme="dark"] .markdown-body code {
      background-color: rgba(110, 118, 129, 0.4);
    }
    body[data-theme="dark"] .markdown-body pre {
      background-color: #1c2128;
    }
    body[data-theme="dark"] .markdown-body table th {
      background-color: #1c2128;
      border-color: #3b434b;
    }
    body[data-theme="dark"] .markdown-body table td {
      border-color: #3b434b;
    }
    body[data-theme="dark"] .markdown-body table tr {
      background-color: #0d1117;
      border-top-color: #21262d;
    }
    body[data-theme="dark"] .markdown-body table tr:nth-child(2n) {
      background-color: #1c2128;
    }
    body[data-theme="dark"] .markdown-body hr {
      background-color: #21262d;
    }
    body[data-theme="dark"] .markdown-body input[type="checkbox"] {
      background-color: #0d1117;
      border-color: #3b434b;
    }
    body[data-theme="dark"] .markdown-body input[type="checkbox"]:checked {
      background-color: #1f6feb;
      border-color: #1f6feb;
    }
    body[data-theme="dark"] .markdown-body input[type="checkbox"]:hover {
      border-color: #58a6ff;
    }
    body[data-theme="dark"] .sidebar {
      background-color: #161b22;
      border-right-color: #21262d;
    }
    body[data-theme="dark"] .toc-title {
      color: #c9d1d9;
    }
    body[data-theme="dark"] .toc-empty {
      color: #8b949e;
    }
    body[data-theme="dark"] .toc-list a {
      color: #58a6ff;
    }
    body[data-theme="dark"] .toc-list a:hover {
      background-color: rgba(88, 166, 255, 0.1);
    }
    body[data-theme="dark"] .toc-header .toc-title:hover,
    body[data-theme="dark"] .toc-action-btn:hover,
    body[data-theme="dark"] .toc-toggle:hover {
      background-color: rgba(88, 166, 255, 0.15);
    }
    body[data-theme="dark"] .toc-action-btn,
    body[data-theme="dark"] .toc-toggle {
      color: #8b949e;
    }
    body[data-theme="dark"] .toc-action-btn:hover,
    body[data-theme="dark"] .toc-toggle:hover {
      color: #58a6ff;
    }
    body[data-theme="dark"] .toc-launcher {
      background-color: #21262d;
      color: #c9d1d9;
    }
    body[data-theme="dark"] .ctx-menu,
    body[data-theme="dark"] .ctx-submenu {
      background-color: #161b22;
      border-color: #30363d;
      color: #c9d1d9;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55), 0 2px 6px rgba(0, 0, 0, 0.4);
    }
    body[data-theme="dark"] .ctx-sep {
      background-color: #30363d;
    }
    body[data-theme="dark"] .ctx-item:hover,
    body[data-theme="dark"] .ctx-item:focus-visible {
      background-color: rgba(88, 166, 255, 0.15);
      color: #58a6ff;
    }
    body[data-theme="dark"] .ctx-item.disabled:hover {
      background-color: transparent;
      color: inherit;
    }
    body[data-theme="dark"] .ctx-check {
      color: #58a6ff;
    }
    body[data-theme="dark"][data-sidebar-mode="floating"] .sidebar {
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
    }
    body[data-theme="dark"] .print-button {
      background-color: #21262d;
      color: #c9d1d9;
    }
    body[data-theme="dark"] .theme-toggle {
      background-color: #21262d;
      color: #c9d1d9;
    }
    body[data-theme="dark"] .resize-handle:hover::after,
    body[data-theme="dark"] .resize-handle.dragging::after {
      background-color: #58a6ff;
    }
    body[data-theme="dark"] .hljs {
      color: #c9d1d9;
      background-color: #1c2128 !important;
    }
    body[data-theme="dark"] .hljs,
    body[data-theme="dark"] .hljs *,
    body[data-theme="dark"] .hljs span,
    body[data-theme="dark"] .hljs > *,
    body[data-theme="dark"] pre code.hljs,
    body[data-theme="dark"] pre code.hljs *,
    body[data-theme="dark"] code.hljs,
    body[data-theme="dark"] code.hljs *,
    body[data-theme="dark"] .hljs [class*="hljs-"] {
      background-color: transparent !important;
      background-image: none !important;
    }
    body[data-theme="dark"] .hljs-comment,
    body[data-theme="dark"] .hljs-quote {
      color: #8b949e;
      font-style: italic;
    }
    body[data-theme="dark"] .hljs-keyword,
    body[data-theme="dark"] .hljs-selector-tag,
    body[data-theme="dark"] .hljs-subst {
      color: #ff7b72;
    }
    body[data-theme="dark"] .hljs-number,
    body[data-theme="dark"] .hljs-literal,
    body[data-theme="dark"] .hljs-variable,
    body[data-theme="dark"] .hljs-template-variable,
    body[data-theme="dark"] .hljs-tag .hljs-attr {
      color: #79c0ff;
    }
    body[data-theme="dark"] .hljs-string,
    body[data-theme="dark"] .hljs-doctag {
      color: #a5d6ff;
    }
    body[data-theme="dark"] .hljs-title,
    body[data-theme="dark"] .hljs-section,
    body[data-theme="dark"] .hljs-selector-id {
      color: #d2a8ff;
      font-weight: bold;
    }
    body[data-theme="dark"] .hljs-subst {
      font-weight: normal;
    }
    body[data-theme="dark"] .hljs-type,
    body[data-theme="dark"] .hljs-class .hljs-title {
      color: #ffa657;
    }
    body[data-theme="dark"] .hljs-tag,
    body[data-theme="dark"] .hljs-name,
    body[data-theme="dark"] .hljs-attribute {
      color: #7ee787;
      font-weight: normal;
    }
    body[data-theme="dark"] .hljs-regexp,
    body[data-theme="dark"] .hljs-link {
      color: #a5d6ff;
    }
    body[data-theme="dark"] .hljs-symbol,
    body[data-theme="dark"] .hljs-bullet {
      color: #ffa657;
    }
    body[data-theme="dark"] .hljs-built_in,
    body[data-theme="dark"] .hljs-builtin-name {
      color: #ffa657;
    }
    body[data-theme="dark"] .hljs-meta {
      color: #79c0ff;
    }
    body[data-theme="dark"] .hljs-deletion {
      background-color: #490202 !important;
      color: #ffdcd7;
    }
    body[data-theme="dark"] .hljs-addition {
      background-color: #0f5323 !important;
      color: #aff5b4;
    }
    body[data-theme="dark"] .hljs-emphasis {
      font-style: italic;
    }
    body[data-theme="dark"] .hljs-strong {
      font-weight: bold;
    }
    body[data-theme="dark"] .hljs-formula {
      color: #79c0ff;
    }
    body[data-theme="dark"] .mermaid {
      background-color: #ffffff;
    }
    body[data-theme="dark"] .katex {
      color: #c9d1d9;
    }
    body[data-theme="dark"] .katex .mord,
    body[data-theme="dark"] .katex .mbin,
    body[data-theme="dark"] .katex .mrel,
    body[data-theme="dark"] .katex .mopen,
    body[data-theme="dark"] .katex .mclose,
    body[data-theme="dark"] .katex .mpunct {
      color: #c9d1d9;
    }
    body[data-theme="dark"] .katex .katex-html {
      color: #c9d1d9;
    }
    @media (max-width: 1024px) {
      .main-content {
        margin-left: 0 !important;
        max-width: 100% !important;
        padding: 20px;
      }
      .resize-handle {
        display: none !important;
      }
    }
    @media print {
      .print-button,
      .theme-toggle {
        display: none !important;
      }
      .sidebar,
      .resize-handle,
      .toc-launcher,
      .ctx-menu {
        display: none !important;
      }
      .main-content {
        margin-left: 0 !important;
        max-width: 100% !important;
        padding: 0 !important;
      }
      .markdown-body h1,
      .markdown-body h2,
      .markdown-body h3,
      .markdown-body h4,
      .markdown-body h5,
      .markdown-body h6 {
        page-break-after: avoid;
      }
      .markdown-body pre,
      .markdown-body table,
      .markdown-body blockquote {
        page-break-inside: avoid;
      }
    }
  </style>
</head>
<body data-theme="light">
  <button class="toc-launcher" type="button" title="${chrome.i18n.getMessage('tocExpand')}" aria-label="${chrome.i18n.getMessage('tocExpand')}">☰</button>
  <div class="sidebar">
    <nav class="toc" id="toc-placeholder"></nav>
  </div>
  <div class="resize-handle"></div>
  <div class="main-content">
    <article class="markdown-body" id="content-placeholder"></article>
  </div>

  <!-- エクスポートHTML用スクリプト -->
  <script>
    (function() {
      'use strict';

      // セキュリティ: 既にレンダリング済みのHTMLコンテンツを使用
      // Markdownを再パースせずに、安全に処理されたコンテンツを使用
      // テンプレートリテラルで埋め込むため、特殊文字をエスケープ
      const renderedContent = \`${renderedContent.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$/g, '\\$')}\`;
      const tocHtml = \`${tocContent.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$/g, '\\$')}\`;

      // DOMに既にレンダリング済みのコンテンツを挿入
      document.getElementById('content-placeholder').innerHTML = renderedContent;
      document.getElementById('toc-placeholder').innerHTML = tocHtml;

      // 画像のsrcを置き換え（Base64埋め込み用）
      const imageMapData = ${JSON.stringify(Array.from(imageMap || new Map()))};
      const imageMapObject = new Map(imageMapData);
      if (imageMapObject.size > 0) {
        document.querySelectorAll('.markdown-body img').forEach(img => {
          const originalSrc = img.getAttribute('src');
          if (originalSrc && imageMapObject.has(originalSrc)) {
            img.setAttribute('src', imageMapObject.get(originalSrc));
          }
        });
      }

      // サイドバースクロール制御
      const sidebar = document.querySelector('.sidebar');
      if (sidebar) {
        sidebar.addEventListener('wheel', function(e) {
          const scrollTop = sidebar.scrollTop;
          const scrollHeight = sidebar.scrollHeight;
          const clientHeight = sidebar.clientHeight;
          const deltaY = e.deltaY;
          const canScrollDown = scrollTop + clientHeight < scrollHeight - 1;
          const canScrollUp = scrollTop > 1;
          if (deltaY > 0) {
            if (canScrollDown) {
              e.stopPropagation();
            } else {
              e.preventDefault();
              e.stopPropagation();
            }
          } else if (deltaY < 0) {
            if (canScrollUp) {
              e.stopPropagation();
            } else {
              e.preventDefault();
              e.stopPropagation();
            }
          }
        }, { passive: false });
      }

      // ===== ディレクトリ（TOC）折りたたみ・三态サイドバー制御 =====
      (function initTocSidebarController() {
        const sidebarEl = document.querySelector('.sidebar');
        const mainEl = document.querySelector('.main-content');
        const handleEl = document.querySelector('.resize-handle');
        const tocNav = document.querySelector('.sidebar .toc');
        const launcherEl = document.querySelector('.toc-launcher');
        if (!sidebarEl || !mainEl || !tocNav) return;

        const readStorage = function(key, fallback) {
          try {
            const value = localStorage.getItem(key);
            return value === null ? fallback : value;
          } catch (error) {
            return fallback;
          }
        };
        const writeStorage = function(key, value) {
          try { localStorage.setItem(key, value); } catch (error) { /* 無視 */ }
        };

        const MODES = ['docked', 'floating', 'collapsed'];
        const MIN_WIDTH = 150;
        const MAX_WIDTH = 600;
        const AUTO_MIN_WIDTH = 200;
        const AUTO_MAX_WIDTH = 560;

        let widthMode = readStorage('markdown-sidebar-width-mode', 'auto');
        if (widthMode !== 'manual' && widthMode !== 'auto') widthMode = 'auto';
        let width = parseInt(readStorage('markdown-sidebar-width', '280'), 10);
        if (isNaN(width) || width < MIN_WIDTH || width > MAX_WIDTH) width = 280;

        const savedMode = readStorage('markdown-sidebar-mode', null);
        let mode = savedMode || 'docked';
        if (MODES.indexOf(mode) === -1) mode = 'docked';
        if (savedMode === null && window.innerWidth <= 1024) mode = 'collapsed';

        let pinned = readStorage('markdown-sidebar-pinned', 'true') !== 'false';
        let floatingOpen = false;
        let prevMode = readStorage('markdown-sidebar-prev-mode', 'docked');
        if (prevMode !== 'docked' && prevMode !== 'floating') prevMode = 'docked';

        const labelSource = tocNav.querySelector('.toc-header') || tocNav;
        const labels = {
          collapse: labelSource.dataset.labelCollapse || 'Collapse',
          expand: labelSource.dataset.labelExpand || 'Expand',
          float: labelSource.dataset.labelFloat || 'Float',
          dock: labelSource.dataset.labelDock || 'Dock',
          pin: labelSource.dataset.labelPin || 'Pin',
          unpin: labelSource.dataset.labelUnpin || 'Unpin',
          resize: labelSource.dataset.labelResize || 'Drag to resize, double-click to reset'
        };

        const floatBtn = tocNav.querySelector('.toc-float-btn');
        const pinBtn = tocNav.querySelector('.toc-pin-btn');
        const collapseBtn = tocNav.querySelector('.toc-collapse-btn');
        const titleEl = tocNav.querySelector('.toc-title');

        const clampWidth = function(value) {
          const maxByViewport = Math.max(MIN_WIDTH, window.innerWidth - 40);
          return Math.max(MIN_WIDTH, Math.min(value, MAX_WIDTH, maxByViewport));
        };
        const getLinkIndent = function(link) {
          let indent = 0;
          let item = link.closest('.toc-item');
          while (item && item !== tocNav) {
            const marginLeft = parseFloat(item.style.marginLeft);
            if (!isNaN(marginLeft)) indent += marginLeft;
            const parentList = item.parentElement;
            if (parentList && parentList.classList && parentList.classList.contains('toc-sublist')) {
              const paddingLeft = parseFloat(getComputedStyle(parentList).paddingLeft);
              if (!isNaN(paddingLeft)) indent += paddingLeft;
            }
            item = parentList ? parentList.closest('.toc-item') : null;
          }
          return indent;
        };
        const computeAutoWidth = function() {
          const links = tocNav.querySelectorAll('.toc-list a');
          if (!links.length) return 280;
          const linkStyle = getComputedStyle(links[0]);
          const measurer = document.createElement('span');
          measurer.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;white-space:nowrap;pointer-events:none;';
          measurer.style.fontFamily = linkStyle.fontFamily;
          measurer.style.fontSize = linkStyle.fontSize;
          measurer.style.fontWeight = linkStyle.fontWeight;
          measurer.style.letterSpacing = linkStyle.letterSpacing;
          document.body.appendChild(measurer);
          let required = 0;
          links.forEach(function(link) {
            measurer.textContent = link.textContent || '';
            const textWidth = measurer.getBoundingClientRect().width;
            const rowWidth = getLinkIndent(link) + 22 + 12 + textWidth;
            if (rowWidth > required) required = rowWidth;
          });
          const titleElForMeasure = tocNav.querySelector('.toc-title');
          if (titleElForMeasure) {
            const titleStyle = getComputedStyle(titleElForMeasure);
            measurer.style.fontFamily = titleStyle.fontFamily;
            measurer.style.fontSize = titleStyle.fontSize;
            measurer.style.fontWeight = titleStyle.fontWeight;
            measurer.style.letterSpacing = titleStyle.letterSpacing;
            measurer.textContent = titleElForMeasure.textContent || '';
            const headerWidth = measurer.getBoundingClientRect().width + 98;
            if (headerWidth > required) required = headerWidth;
          }
          document.body.removeChild(measurer);
          const total = required + 60 + 8;
          return Math.max(AUTO_MIN_WIDTH, Math.min(AUTO_MAX_WIDTH, Math.ceil(total)));
        };
        const getClampedWidth = function() {
          const desired = widthMode === 'manual' ? width : computeAutoWidth();
          return clampWidth(desired);
        };

        const updateButtons = function() {
          if (floatBtn) {
            floatBtn.textContent = mode === 'floating' ? '⇤' : '⧉';
            floatBtn.title = mode === 'floating' ? labels.dock : labels.float;
            floatBtn.setAttribute('aria-label', floatBtn.title);
          }
          if (pinBtn) {
            pinBtn.style.display = mode === 'floating' ? 'inline-flex' : 'none';
            pinBtn.textContent = pinned ? '📌' : '📍';
            pinBtn.title = pinned ? labels.unpin : labels.pin;
            pinBtn.setAttribute('aria-label', pinBtn.title);
          }
          if (collapseBtn) {
            collapseBtn.title = labels.collapse;
            collapseBtn.setAttribute('aria-label', labels.collapse);
          }
          if (titleEl) titleEl.title = labels.collapse;
          if (launcherEl) {
            launcherEl.title = labels.expand;
            launcherEl.setAttribute('aria-label', labels.expand);
          }
        };

        const applyLayout = function() {
          const clamped = getClampedWidth();
          const narrow = window.innerWidth <= 1024;
          document.body.setAttribute('data-sidebar-mode', mode);
          document.body.classList.toggle('floating-pinned', mode === 'floating' && pinned);
          document.body.classList.toggle('floating-open', mode === 'floating' && (pinned || floatingOpen));
          if (mode === 'docked' || (mode === 'floating' && (pinned || floatingOpen))) {
            document.body.classList.remove('launcher-visible');
          }

          sidebarEl.style.width = clamped + 'px';
          sidebarEl.style.transform = '';
          sidebarEl.style.visibility = '';
          sidebarEl.style.pointerEvents = '';
          if (handleEl) {
            handleEl.style.left = clamped + 'px';
            handleEl.style.display = (narrow || mode === 'collapsed') ? 'none' : '';
            handleEl.title = labels.resize;
            handleEl.setAttribute('aria-label', labels.resize);
          }

          if (mode === 'docked' && !narrow) {
            mainEl.style.marginLeft = clamped + 'px';
            mainEl.style.maxWidth = 'calc(100% - ' + clamped + 'px)';
          } else {
            mainEl.style.marginLeft = '0px';
            mainEl.style.maxWidth = '100%';
          }
          updateButtons();
        };

        const setMode = function(nextMode) {
          if (nextMode === 'collapsed') {
            if (mode === 'docked' || mode === 'floating') {
              prevMode = mode;
              writeStorage('markdown-sidebar-prev-mode', prevMode);
            }
          } else {
            floatingOpen = false;
          }
          mode = nextMode;
          writeStorage('markdown-sidebar-mode', mode);
          applyLayout();
        };

        let closeTimer = null;
        let isResizing = false;
        const openFloating = function() {
          if (mode !== 'floating' || pinned) return;
          floatingOpen = true;
          document.body.classList.add('floating-open');
        };
        const scheduleCloseFloating = function() {
          if (mode !== 'floating' || pinned || isResizing) return;
          clearTimeout(closeTimer);
          closeTimer = setTimeout(function() {
            if (mode !== 'floating' || pinned || isResizing) return;
            floatingOpen = false;
            document.body.classList.remove('floating-open');
            hideLauncherIfPointerAway();
          }, 260);
        };

        const toggleFloatingPin = function() {
          if (mode !== 'floating') return;
          pinned = !pinned;
          floatingOpen = pinned;
          writeStorage('markdown-sidebar-pinned', pinned ? 'true' : 'false');
          applyLayout();
        };

        // 目录唤出按钮：鼠标靠近左上角一定距离时显示，移开自动隐藏
        const LAUNCHER_TRIGGER_DISTANCE = 80;
        const LAUNCHER_HIDE_DELAY = 260;
        // 桌面横版下，鼠标移到屏幕左侧边缘区域即可展开「悬浮跟随」目录
        const LEFT_EDGE_TRIGGER_WIDTH = 24;
        const isDesktopLandscape = function() {
          return window.innerWidth > window.innerHeight && window.innerWidth > 1024;
        };
        let launcherHideTimer = null;
        let lastPointerX = -1;
        let lastPointerY = -1;

        const isLauncherAvailable = function() {
          return mode === 'collapsed' || (mode === 'floating' && !pinned && !floatingOpen);
        };
        const isPointerNearLauncher = function(x, y) {
          if (!launcherEl || x < 0 || y < 0) return false;
          const rect = launcherEl.getBoundingClientRect();
          const dx = Math.max(rect.left - x, 0, x - rect.right);
          const dy = Math.max(rect.top - y, 0, y - rect.bottom);
          return Math.sqrt(dx * dx + dy * dy) <= LAUNCHER_TRIGGER_DISTANCE;
        };
        const showLauncher = function() {
          if (!launcherEl) return;
          clearTimeout(launcherHideTimer);
          document.body.classList.add('launcher-visible');
        };
        const hideLauncher = function() {
          clearTimeout(launcherHideTimer);
          document.body.classList.remove('launcher-visible');
        };
        const scheduleHideLauncher = function() {
          clearTimeout(launcherHideTimer);
          launcherHideTimer = setTimeout(function() {
            if (launcherEl && launcherEl.matches && launcherEl.matches(':hover')) return;
            document.body.classList.remove('launcher-visible');
          }, LAUNCHER_HIDE_DELAY);
        };
        function hideLauncherIfPointerAway() {
          if (!isPointerNearLauncher(lastPointerX, lastPointerY)) {
            document.body.classList.remove('launcher-visible');
          }
        }
        document.addEventListener('mousemove', function(e) {
          lastPointerX = e.clientX;
          lastPointerY = e.clientY;
          if (!launcherEl) return;
          if (mode === 'floating' && !pinned && isDesktopLandscape() && e.clientX <= LEFT_EDGE_TRIGGER_WIDTH) {
            clearTimeout(closeTimer);
            openFloating();
          }
          if (!isLauncherAvailable()) {
            document.body.classList.remove('launcher-visible');
            return;
          }
          if (isPointerNearLauncher(e.clientX, e.clientY)) {
            showLauncher();
          } else if (document.body.classList.contains('launcher-visible')) {
            scheduleHideLauncher();
          }
        }, { passive: true });
        document.documentElement.addEventListener('mouseleave', function() {
          lastPointerX = -1;
          lastPointerY = -1;
          scheduleHideLauncher();
        });
        if (launcherEl) {
          launcherEl.addEventListener('mouseenter', function() {
            if (isLauncherAvailable()) showLauncher();
          });
          launcherEl.addEventListener('mouseleave', scheduleHideLauncher);
          launcherEl.addEventListener('focus', function() {
            if (isLauncherAvailable()) showLauncher();
          });
          launcherEl.addEventListener('blur', scheduleHideLauncher);
        }

        // 其他模块（自定义右键菜单）から目录状態を操作するためのAPI
        window.__localMarkdownViewerToc = {
          getState: function() {
            return { mode: mode, pinned: pinned, floatingOpen: floatingOpen };
          },
          applyState: function(targetMode, targetPinned) {
            if (MODES.indexOf(targetMode) === -1) return;
            if (targetMode === 'floating') {
              const nextPinned = targetPinned !== false;
              pinned = nextPinned;
              floatingOpen = nextPinned;
              writeStorage('markdown-sidebar-pinned', pinned ? 'true' : 'false');
              if (mode === 'floating') {
                applyLayout();
              } else {
                mode = 'floating';
                writeStorage('markdown-sidebar-mode', mode);
                applyLayout();
              }
              return;
            }
            if (targetMode === 'collapsed') {
              setMode('collapsed');
              return;
            }
            setMode('docked');
          }
        };

        if (titleEl) {
          const onTitleActivate = function() {
            if (mode === 'docked') {
              setMode('collapsed');
            } else if (mode === 'floating') {
              toggleFloatingPin();
            }
          };
          titleEl.addEventListener('click', onTitleActivate);
          titleEl.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onTitleActivate();
            }
          });
        }

        if (floatBtn) {
          floatBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            if (mode === 'floating') {
              setMode('docked');
            } else {
              pinned = true;
              floatingOpen = true;
              writeStorage('markdown-sidebar-pinned', 'true');
              mode = 'floating';
              writeStorage('markdown-sidebar-mode', mode);
              applyLayout();
            }
          });
        }

        if (pinBtn) {
          pinBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            toggleFloatingPin();
          });
        }

        if (collapseBtn) {
          collapseBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            if (mode === 'collapsed') {
              setMode(prevMode);
            } else {
              setMode('collapsed');
            }
          });
        }

        if (launcherEl) {
          launcherEl.addEventListener('click', function(e) {
            e.stopPropagation();
            if (mode === 'collapsed') {
              setMode(prevMode);
            } else if (mode === 'floating') {
              openFloating();
            }
          });
          launcherEl.addEventListener('mouseenter', function() {
            if (mode === 'floating' && !pinned) {
              clearTimeout(closeTimer);
              openFloating();
            }
          });
          launcherEl.addEventListener('mouseleave', scheduleCloseFloating);
        }

        sidebarEl.addEventListener('mouseenter', function() {
          if (mode === 'floating' && !pinned) {
            clearTimeout(closeTimer);
            openFloating();
          }
        });
        sidebarEl.addEventListener('mouseleave', scheduleCloseFloating);

        // ディレクトリ項目の折りたたみ
        const saveCollapsedState = function() {
          const ids = [];
          tocNav.querySelectorAll('.toc-item.has-children.collapsed').forEach(function(item) {
            if (item.dataset.target) ids.push(item.dataset.target);
          });
          writeStorage('markdown-toc-collapsed', JSON.stringify(ids));
        };
        const toggleItem = function(item) {
          const collapsed = item.classList.toggle('collapsed');
          const toggle = item.querySelector(':scope > .toc-row > .toc-toggle');
          if (toggle) toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
          saveCollapsedState();
        };
        tocNav.addEventListener('click', function(e) {
          const toggle = e.target.closest('.toc-toggle');
          if (toggle) {
            const item = toggle.closest('.toc-item');
            if (item) {
              e.preventDefault();
              e.stopPropagation();
              toggleItem(item);
            }
            return;
          }
          const link = e.target.closest('.toc-list a');
          if (link) {
            const item = link.closest('.toc-item.has-children');
            if (item) toggleItem(item);
          }
        });

        // サイドバー幅のリサイズ（ドッキング・フローティング表示中に右端をドラッグ）
        if (handleEl) {
          let resizeStartX = 0;
          let resizeStartWidth = 0;
          let resizeMoved = false;
          const canResizeNow = function() {
            if (window.innerWidth <= 1024) return false;
            return mode === 'docked' || (mode === 'floating' && (pinned || floatingOpen));
          };
          handleEl.addEventListener('mouseenter', function() {
            if (mode === 'floating' && !pinned) clearTimeout(closeTimer);
          });
          handleEl.addEventListener('mouseleave', function() {
            if (mode === 'floating' && !pinned && !isResizing) scheduleCloseFloating();
          });
          handleEl.addEventListener('mousedown', function(e) {
            if (!canResizeNow()) return;
            isResizing = true;
            resizeMoved = false;
            resizeStartX = e.clientX;
            resizeStartWidth = sidebarEl.offsetWidth;
            handleEl.classList.add('dragging');
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            if (mode === 'floating') clearTimeout(closeTimer);
            e.preventDefault();
          });
          document.addEventListener('mousemove', function(e) {
            if (!isResizing) return;
            const deltaX = e.clientX - resizeStartX;
            if (Math.abs(deltaX) > 0) resizeMoved = true;
            if (resizeMoved) {
              widthMode = 'manual';
              width = Math.round(clampWidth(resizeStartWidth + deltaX));
              applyLayout();
            }
            e.preventDefault();
          });
          document.addEventListener('mouseup', function() {
            if (!isResizing) return;
            isResizing = false;
            handleEl.classList.remove('dragging');
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            if (resizeMoved) {
              writeStorage('markdown-sidebar-width-mode', 'manual');
              writeStorage('markdown-sidebar-width', String(width));
            }
          });
          handleEl.addEventListener('dblclick', function(e) {
            if (!canResizeNow()) return;
            e.preventDefault();
            widthMode = 'auto';
            writeStorage('markdown-sidebar-width-mode', 'auto');
            writeStorage('markdown-sidebar-width', String(getClampedWidth()));
            applyLayout();
          });
        }

        window.addEventListener('resize', applyLayout);
        applyLayout();
      })();

      // 印刷ボタン
      const printButton = document.querySelector('.print-button');
      if (printButton) {
        printButton.addEventListener('click', function() {
          window.print();
        });
      }

      // ダークモード切り替え
      const themeToggle = document.querySelector('.theme-toggle');
      if (themeToggle) {
        themeToggle.addEventListener('click', function() {
          const currentTheme = document.body.getAttribute('data-theme');
          const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
          document.body.setAttribute('data-theme', newTheme);
          themeToggle.textContent = newTheme === 'dark' ? '🌙' : '☀️';
        });
      }

      // ===== 自定义右键菜单（屏蔽原生菜单，统一样式） =====
      (function initCustomContextMenu() {
        const menuLabels = ${JSON.stringify(ctxLabels)};
        const menu = document.createElement('div');
        menu.className = 'ctx-menu';
        menu.setAttribute('role', 'menu');
        menu.hidden = true;

        const createItem = function(options) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ctx-item' + (options.className ? ' ' + options.className : '');
          btn.setAttribute('role', options.role || 'menuitem');
          if (options.action) btn.dataset.action = options.action;
          if (options.icon) {
            const icon = document.createElement('span');
            icon.className = (options.check ? 'ctx-check' : 'ctx-icon');
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = options.icon;
            btn.appendChild(icon);
          }
          const label = document.createElement('span');
          label.className = 'ctx-label';
          label.textContent = options.label;
          btn.appendChild(label);
          if (options.arrow) {
            const arrow = document.createElement('span');
            arrow.className = 'ctx-arrow';
            arrow.setAttribute('aria-hidden', 'true');
            arrow.textContent = '▸';
            btn.appendChild(arrow);
          }
          return btn;
        };
        const createSeparator = function() {
          const sep = document.createElement('div');
          sep.className = 'ctx-sep';
          sep.setAttribute('role', 'separator');
          return sep;
        };

        const copyItem = createItem({ action: 'copy', label: menuLabels.copy, icon: '❐' });
        const selectAllItem = createItem({ action: 'selectAll', label: menuLabels.selectAll, icon: '▣' });
        const printItem = createItem({ action: 'print', label: menuLabels.print, icon: '⎙' });
        const themeItem = createItem({ action: 'theme', label: menuLabels.themeToDark, icon: '◐' });

        const group = document.createElement('div');
        group.className = 'ctx-group';
        const tocParent = createItem({ label: menuLabels.showToc, icon: '☰', arrow: true });
        tocParent.setAttribute('aria-haspopup', 'true');
        tocParent.setAttribute('aria-expanded', 'false');
        const submenu = document.createElement('div');
        submenu.className = 'ctx-submenu';
        submenu.setAttribute('role', 'menu');

        const tocOptions = [
          { key: 'docked', mode: 'docked', pinned: true, label: menuLabels.tocDocked },
          { key: 'floating-pinned', mode: 'floating', pinned: true, label: menuLabels.tocFloatingPinned },
          { key: 'floating-hover', mode: 'floating', pinned: false, label: menuLabels.tocFloatingHover },
          { key: 'collapsed', mode: 'collapsed', pinned: true, label: menuLabels.tocCollapsed }
        ];
        tocOptions.forEach(function(opt) {
          const item = createItem({ className: 'ctx-check-item', role: 'menuitemradio', label: opt.label, icon: '✓', check: true });
          item.dataset.tocMode = opt.mode;
          item.dataset.tocPinned = opt.pinned ? 'true' : 'false';
          item.dataset.tocKey = opt.key;
          item.setAttribute('aria-checked', 'false');
          submenu.appendChild(item);
        });

        group.appendChild(tocParent);
        group.appendChild(submenu);
        menu.appendChild(copyItem);
        menu.appendChild(selectAllItem);
        menu.appendChild(createSeparator());
        menu.appendChild(group);
        menu.appendChild(createSeparator());
        menu.appendChild(printItem);
        menu.appendChild(themeItem);
        document.body.appendChild(menu);

        const getCurrentTocKey = function() {
          const api = window.__localMarkdownViewerToc;
          const state = api && api.getState ? api.getState() : { mode: 'docked', pinned: true };
          if (state.mode === 'collapsed') return 'collapsed';
          if (state.mode === 'floating') return state.pinned ? 'floating-pinned' : 'floating-hover';
          return 'docked';
        };
        const refreshTocChecks = function() {
          const current = getCurrentTocKey();
          submenu.querySelectorAll('.ctx-check-item').forEach(function(item) {
            const active = item.dataset.tocKey === current;
            item.classList.toggle('active', active);
            item.setAttribute('aria-checked', active ? 'true' : 'false');
          });
        };
        const updateDynamicItems = function() {
          const sel = window.getSelection();
          const hasSelection = !!(sel && sel.toString().length > 0);
          copyItem.classList.toggle('disabled', !hasSelection);
          copyItem.setAttribute('aria-disabled', hasSelection ? 'false' : 'true');
          const themeLabel = themeItem.querySelector('.ctx-label');
          if (themeLabel) {
            themeLabel.textContent = document.body.getAttribute('data-theme') === 'dark'
              ? menuLabels.themeToLight : menuLabels.themeToDark;
          }
          refreshTocChecks();
        };

        const SUBMENU_CLOSE_DELAY = 350;
        let submenuCloseTimer = null;
        const cancelSubmenuClose = function() {
          if (submenuCloseTimer) {
            clearTimeout(submenuCloseTimer);
            submenuCloseTimer = null;
          }
        };
        const openGroup = function() {
          cancelSubmenuClose();
          group.classList.add('open');
          tocParent.setAttribute('aria-expanded', 'true');
          submenu.classList.remove('flip');
          submenu.style.top = '-6px';
          const menuRect = menu.getBoundingClientRect();
          const subWidth = submenu.offsetWidth;
          if (window.innerWidth - menuRect.right < subWidth + 16) {
            submenu.classList.add('flip');
          }
          const subRect = submenu.getBoundingClientRect();
          let shift = 0;
          if (subRect.bottom > window.innerHeight - 8) shift = window.innerHeight - 8 - subRect.bottom;
          if (subRect.top + shift < 8) shift = 8 - subRect.top;
          if (shift) submenu.style.top = (parseFloat(submenu.style.top) + shift) + 'px';
        };
        const closeGroup = function() {
          cancelSubmenuClose();
          group.classList.remove('open');
          tocParent.setAttribute('aria-expanded', 'false');
          submenu.classList.remove('flip');
          submenu.style.top = '';
        };
        const scheduleCloseGroup = function() {
          cancelSubmenuClose();
          submenuCloseTimer = setTimeout(function() {
            submenuCloseTimer = null;
            closeGroup();
          }, SUBMENU_CLOSE_DELAY);
        };
        group.addEventListener('mouseenter', openGroup);
        group.addEventListener('mouseleave', scheduleCloseGroup);
        submenu.addEventListener('mouseenter', cancelSubmenuClose);
        submenu.addEventListener('mouseleave', scheduleCloseGroup);
        tocParent.addEventListener('click', function(e) {
          e.stopPropagation();
          if (group.classList.contains('open')) closeGroup(); else openGroup();
        });

        const fallbackCopy = function(text) {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.top = '-1000px';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand('copy'); } catch (error) { /* 無視 */ }
          document.body.removeChild(ta);
        };
        const copyText = function(text) {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(function() { fallbackCopy(text); });
          } else {
            fallbackCopy(text);
          }
        };
        const toggleTheme = function() {
          const current = document.body.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
          const next = current === 'dark' ? 'light' : 'dark';
          document.body.setAttribute('data-theme', next);
          const themeBtn = document.querySelector('.theme-toggle');
          if (themeBtn) themeBtn.textContent = next === 'dark' ? '🌙' : '☀️';
          try { localStorage.setItem('markdown-theme', next); } catch (error) { /* 無視 */ }
        };

        const closeMenu = function() {
          if (menu.hidden) return;
          menu.hidden = true;
          closeGroup();
        };
        const positionMenu = function(x, y) {
          menu.style.left = '0px';
          menu.style.top = '0px';
          const rect = menu.getBoundingClientRect();
          const margin = 8;
          const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
          const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
          menu.style.left = left + 'px';
          menu.style.top = top + 'px';
        };

        menu.addEventListener('click', function(e) {
          const tocItem = e.target.closest('.ctx-check-item');
          if (tocItem) {
            const api = window.__localMarkdownViewerToc;
            if (api && api.applyState) {
              api.applyState(tocItem.dataset.tocMode, tocItem.dataset.tocPinned === 'true');
            }
            refreshTocChecks();
            closeMenu();
            return;
          }
          const item = e.target.closest('.ctx-item');
          if (!item || item.classList.contains('disabled')) return;
          const action = item.dataset.action;
          if (action === 'copy') {
            const sel = window.getSelection();
            const text = sel ? sel.toString() : '';
            if (text) copyText(text);
            closeMenu();
          } else if (action === 'selectAll') {
            const target = document.querySelector('.markdown-body') || document.body;
            const range = document.createRange();
            range.selectNodeContents(target);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            closeMenu();
          } else if (action === 'print') {
            closeMenu();
            window.print();
          } else if (action === 'theme') {
            toggleTheme();
            closeMenu();
          }
        });

        document.addEventListener('contextmenu', function(e) {
          e.preventDefault();
          e.stopPropagation();
          closeGroup();
          updateDynamicItems();
          menu.hidden = false;
          let x = e.clientX;
          let y = e.clientY;
          if (!x && !y) {
            const targetEl = e.target && e.target.getBoundingClientRect ? e.target : null;
            const targetRect = targetEl ? targetEl.getBoundingClientRect() : null;
            x = targetRect ? targetRect.left + 8 : 20;
            y = targetRect ? targetRect.bottom + 4 : 20;
          }
          positionMenu(x, y);
        }, true);
        document.addEventListener('mousedown', function(e) {
          if (!menu.hidden && !menu.contains(e.target)) closeMenu();
        }, true);
        document.addEventListener('keydown', function(e) {
          if (e.key === 'Escape' && !menu.hidden) {
            e.preventDefault();
            closeMenu();
          }
        });
        window.addEventListener('resize', closeMenu);
        window.addEventListener('blur', closeMenu);
        window.addEventListener('scroll', closeMenu, true);
      })();

      ${hasGanttChart ? `// Mermaidダイアグラムの初期化と描画（ガントチャートのみ）
      // オンライン時: 埋め込まれたMermaid.jsで再描画
      // オフライン時: 保存済みSVGを使用
      if (typeof mermaid !== 'undefined') {
        // Mermaidの設定（デフォルトテーマを使用）
        mermaid.initialize({
          startOnLoad: false,
          theme: 'default',
          securityLevel: 'strict',
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif'
        });

        // 元のMermaidコードを保存（data-mermaid-code属性から取得）
        const mermaidOriginalCodes = [];
        const mermaidElements = document.querySelectorAll('.mermaid');
        mermaidElements.forEach(function(element) {
          const code = element.getAttribute('data-mermaid-code');
          if (code) {
            mermaidOriginalCodes.push(code);
          }
        });

        // Mermaidダイアグラムを描画する関数
        function renderMermaid() {
          const elements = document.querySelectorAll('.mermaid');
          if (elements.length > 0) {
            // 既存のSVGをクリアして元のコードに戻す
            elements.forEach(function(element, index) {
              if (index < mermaidOriginalCodes.length) {
                element.innerHTML = '';
                element.textContent = mermaidOriginalCodes[index];
                element.removeAttribute('data-processed');
              }
            });

            // 再描画を実行
            mermaid.run({
              querySelector: '.mermaid'
            }).catch(function(err) {
              console.error('Mermaid rendering error:', err);
            });
          }
        }

        // 初回描画
        if (mermaidElements.length > 0) {
          mermaidElements.forEach(function(element, index) {
            element.setAttribute('id', 'mermaid-diagram-' + index);
          });
          renderMermaid();
        }

        // ウィンドウリサイズ時に再描画（debounce処理付き）
        let resizeTimer;
        window.addEventListener('resize', function() {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(function() {
            renderMermaid();
          }, 300); // 300ms後に再描画
        });
      } else {
        // Mermaid.jsが読み込めない場合（オフライン時）
        // 保存済みのSVGをそのまま使用（何もしない）
        console.info('Mermaid.js not available. Using pre-rendered SVG diagrams.');
      }` : ''}
    })();
  </script>
</body>
</html>`;

    return exportHTML;
  }

  // TOC付きHTMLを生成
  const result = generateTOC(htmlContent);

  // サイドバー幅：手動調整時のみ保存値を使用（未調整時は実行時に内容へ自動フィット）
  let sidebarWidth = 280;
  if (localStorage.getItem('markdown-sidebar-width-mode') === 'manual') {
    const savedSidebarWidth = parseInt(localStorage.getItem('markdown-sidebar-width') || '280', 10);
    if (!isNaN(savedSidebarWidth) && savedSidebarWidth >= 150 && savedSidebarWidth <= 600) {
      sidebarWidth = savedSidebarWidth;
    }
  }

  // localStorageから保存されたダークモード設定を取得（デフォルト: light）
  // セキュリティ: ホワイトリスト検証
  const rawTheme = localStorage.getItem('markdown-theme');
  const savedTheme = (rawTheme === 'dark' || rawTheme === 'light') ? rawTheme : 'light';
  const isDarkMode = savedTheme === 'dark';

  // ページを書き換え
  document.documentElement.innerHTML = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'self'; img-src 'self' data: file: https: http:; style-src 'self' 'unsafe-inline'; script-src 'none';">
  <title>${escapeHtml(decodedPath.split('/').pop())} - Markdown Preview</title>
  <link rel="stylesheet" href="${chrome.runtime.getURL('libs/katex.min.css')}">
  <style>
    /* GitHub Markdown Style */
    .markdown-body {
      -ms-text-size-adjust: 100%;
      -webkit-text-size-adjust: 100%;
      margin: 0;
      color: #24292f;
      background-color: #ffffff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji";
      font-size: 16px;
      line-height: 1.5;
      word-wrap: break-word;
    }
    .markdown-body a {
      background-color: transparent;
      color: #0969da;
      text-decoration: none;
    }
    .markdown-body a:hover {
      text-decoration: underline;
    }
    .markdown-body strong {
      font-weight: 600;
    }
    .markdown-body h1,
    .markdown-body h2,
    .markdown-body h3,
    .markdown-body h4,
    .markdown-body h5,
    .markdown-body h6 {
      margin-top: 24px;
      margin-bottom: 16px;
      font-weight: 600;
      line-height: 1.25;
    }
    .markdown-body h1 {
      font-size: 2em;
      border-bottom: 1px solid #d0d7de;
      padding-bottom: 0.3em;
      margin-top: 0;
    }
    .markdown-body h2 {
      font-size: 1.5em;
      border-bottom: 1px solid #d0d7de;
      padding-bottom: 0.3em;
    }
    .markdown-body h3 {
      font-size: 1.25em;
    }
    .markdown-body h4 {
      font-size: 1em;
    }
    .markdown-body h5 {
      font-size: 0.875em;
    }
    .markdown-body h6 {
      font-size: 0.85em;
      color: #57606a;
    }
    .markdown-body p {
      margin-top: 0;
      margin-bottom: 16px;
    }
    .markdown-body p + p {
      margin-top: 16px;
    }
    /* ソースの空行を 1 行分の高さで表示する（Notepad 風） */
    .markdown-body .md-blank-line {
      height: 1.5em;
      margin: 0;
      padding: 0;
      border: 0;
    }
    .markdown-body > *:has(+ .md-blank-line) {
      margin-bottom: 0;
    }
    .markdown-body > .md-blank-line + * {
      margin-top: 0;
    }
    .markdown-body blockquote {
      margin: 0;
      padding: 0 1em;
      color: #57606a;
      border-left: 0.25em solid #d0d7de;
    }
    .markdown-body ul,
    .markdown-body ol {
      margin-top: 0;
      margin-bottom: 0;
      padding-left: 2em;
    }
    .markdown-body ul ul,
    .markdown-body ul ol,
    .markdown-body ol ol,
    .markdown-body ol ul {
      margin-top: 0;
      margin-bottom: 0;
    }
    .markdown-body li {
      margin-bottom: 0.25em;
    }
    .markdown-body li > p {
      margin-top: 16px;
    }
    .markdown-body li + li {
      margin-top: 0.25em;
    }
    .markdown-body code {
      padding: 0.2em 0.4em;
      margin: 0;
      font-size: 85%;
      background-color: rgba(175, 184, 193, 0.2);
      border-radius: 6px;
      font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
      vertical-align: baseline;
    }
    .markdown-body del {
      text-decoration: line-through;
    }
    .markdown-body pre {
      padding: 16px;
      overflow: auto;
      font-size: 85%;
      line-height: 1.45;
      background-color: #f6f8fa;
      border-radius: 6px;
      margin-top: 0;
      margin-bottom: 16px;
    }
    .markdown-body pre code {
      display: inline;
      padding: 0;
      margin: 0;
      overflow: visible;
      line-height: inherit;
      word-wrap: normal;
      background-color: transparent;
      border: 0;
      font-size: 100%;
    }
    .markdown-body table {
      border-spacing: 0;
      border-collapse: collapse;
      display: block;
      width: max-content;
      max-width: 100%;
      overflow: auto;
      margin-top: 0;
      margin-bottom: 16px;
    }
    .markdown-body table th {
      font-weight: 600;
      padding: 6px 13px;
      border: 1px solid #d0d7de;
      background-color: #f6f8fa;
    }
    .markdown-body table td {
      padding: 6px 13px;
      border: 1px solid #d0d7de;
    }
    .markdown-body table tr {
      background-color: #ffffff;
      border-top: 1px solid #d0d7de;
    }
    .markdown-body table tr:nth-child(2n) {
      background-color: #f6f8fa;
    }
    /* YAMLフロントマター表示用テーブル（GitHub互換） */
    .markdown-body .frontmatter-table th {
      text-align: left;
      vertical-align: top;
      white-space: nowrap;
    }
    .markdown-body .frontmatter-table td > ul {
      margin: 0;
      padding-left: 1.2em;
    }
    .markdown-body .frontmatter-table table {
      margin: 0;
    }
    .markdown-body img {
      max-width: 100%;
      box-sizing: content-box;
      background-color: #ffffff;
    }
    .markdown-body hr {
      height: 0.25em;
      padding: 0;
      margin: 24px 0;
      background-color: #d0d7de;
      border: 0;
    }
    .markdown-body input[type="checkbox"] {
      margin: 0 0.5em 0.25em -1.6em;
      vertical-align: middle;
      width: 16px;
      height: 16px;
      cursor: pointer;
      appearance: none;
      -webkit-appearance: none;
      border: 1px solid #d0d7de;
      border-radius: 3px;
      background-color: #ffffff;
      position: relative;
    }
    .markdown-body input[type="checkbox"]:checked {
      background-color: #0969da;
      border-color: #0969da;
    }
    .markdown-body input[type="checkbox"]:checked::after {
      content: '';
      position: absolute;
      left: 4px;
      top: 1px;
      width: 5px;
      height: 9px;
      border: solid white;
      border-width: 0 2px 2px 0;
      transform: rotate(45deg);
    }
    .markdown-body input[type="checkbox"]:hover {
      border-color: #0969da;
    }
    .markdown-body ul.task-list {
      list-style-type: none;
      padding-left: 1.5em;
    }
    .markdown-body .task-list-item {
      list-style-type: none;
    }
    .markdown-body .task-list-item input {
      margin: 0 0.5em 0.25em -1.6em;
      vertical-align: middle;
    }
    .markdown-body .hljs {
      background-color: #f6f8fa !important;
      padding: 0;
    }
    /* ライトモードでもhighlight.jsの全要素の背景色を強制的に透明に */
    .hljs,
    .hljs *,
    .hljs span,
    .hljs > *,
    pre code.hljs,
    pre code.hljs *,
    code.hljs,
    code.hljs *,
    .hljs [class*="hljs-"] {
      background-color: transparent !important;
      background-image: none !important;
    }
    /* Mermaidダイアグラムのスタイル */
    .mermaid {
      display: block;
      margin: 16px auto;
      padding: 48px;
      background-color: #ffffff;
      border-radius: 6px;
      overflow: visible;
      text-align: center;
    }
    .mermaid svg {
      max-width: 100%;
      height: auto;
      display: inline-block;
    }
    /* KaTeX数式のスタイル（katex.min.cssから提供される） */
    body {
      margin: 0;
      padding: 0;
      background-color: #ffffff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif;
      display: flex;
    }
    .sidebar {
      position: fixed;
      left: 0;
      top: 0;
      width: ${sidebarWidth}px;
      height: 100vh;
      overflow-y: auto;
      overflow-x: hidden;
      background-color: #f6f8fa;
      border-right: 1px solid #d0d7de;
      padding: 20px;
      box-sizing: border-box;
    }
    .resize-handle {
      position: fixed;
      left: ${sidebarWidth}px;
      top: 0;
      width: 8px;
      margin-left: -4px;
      height: 100vh;
      background-color: transparent;
      cursor: col-resize;
      z-index: 1350;
      transition: background-color 0.2s;
    }
    .resize-handle::after {
      content: "";
      position: absolute;
      top: 0;
      bottom: 0;
      left: 3px;
      width: 2px;
      background-color: transparent;
      transition: background-color 0.2s;
    }
    .resize-handle:hover::after {
      background-color: #0969da;
    }
    .resize-handle.dragging::after {
      background-color: #0969da;
    }
    .main-content {
      margin-left: ${sidebarWidth}px;
      flex: 1;
      padding: 45px;
      max-width: calc(100% - ${sidebarWidth}px);
      box-sizing: border-box;
    }
    .toc {
      background-color: transparent;
      border: none;
      border-radius: 0;
      padding: 0;
      margin: 0;
    }
    .toc-title {
      margin: 0 0 8px 0;
      font-size: 18px;
      font-weight: 600;
      color: #24292f;
    }
    .toc-list {
      list-style: none;
      padding-left: 0;
      margin: 0;
    }
    .toc-list ul {
      list-style: none;
      padding-left: 20px;
      margin: 4px 0;
    }
    .toc-list li {
      margin: 4px 0;
    }
    .toc-list a {
      color: #0969da;
      text-decoration: none;
      line-height: 1.5;
      font-size: 14px;
      display: block;
      padding: 4px 8px;
      border-radius: 3px;
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .toc-list a:hover {
      text-decoration: underline;
      background-color: rgba(9, 105, 218, 0.1);
    }
    /* ディレクトリ（TOC）折りたたみ・三态サイドバー用スタイル */
    .sidebar {
      transition: transform 0.22s ease, box-shadow 0.22s ease, visibility 0.22s ease;
      z-index: 1100;
    }
    .toc-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }
    .toc-header .toc-title {
      margin: 0;
      cursor: pointer;
      user-select: none;
      border-radius: 4px;
      padding: 2px 4px;
      flex: 1;
      min-width: 0;
    }
    .toc-header .toc-title:hover {
      background-color: rgba(9, 105, 218, 0.1);
    }
    .toc-actions {
      display: flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }
    .toc-action-btn {
      width: 26px;
      height: 26px;
      padding: 0;
      border: none;
      border-radius: 4px;
      background-color: transparent;
      color: #57606a;
      font-size: 14px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .toc-action-btn:hover {
      background-color: rgba(9, 105, 218, 0.12);
      color: #0969da;
    }
    .toc-row {
      display: flex;
      align-items: flex-start;
      gap: 2px;
      min-width: 0;
    }
    .toc-toggle,
    .toc-toggle-spacer {
      flex-shrink: 0;
      width: 20px;
      height: 26px;
      padding: 0;
      margin: 0;
      box-sizing: border-box;
    }
    .toc-toggle {
      border: none;
      border-radius: 4px;
      background-color: transparent;
      color: #57606a;
      font-size: 12px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.15s ease, background-color 0.15s ease;
    }
    .toc-toggle:hover {
      background-color: rgba(9, 105, 218, 0.12);
    }
    .toc-item.collapsed > .toc-row > .toc-toggle {
      transform: rotate(-90deg);
    }
    .toc-item.collapsed > .toc-sublist {
      display: none;
    }
    .toc-list a {
      flex: 1;
      min-width: 0;
      padding: 4px 6px;
    }
    .toc-sublist {
      list-style: none;
      margin: 2px 0 0 0;
      padding-left: 16px;
    }
    .toc-sublist .toc-item {
      margin: 2px 0;
    }
    .toc-empty {
      margin: 4px 0 0 0;
      padding: 6px 4px;
      font-size: 13px;
      line-height: 1.5;
      color: #6e7781;
    }
    /* 收起状态 */
    body[data-sidebar-mode="collapsed"] .sidebar {
      transform: translateX(-100%);
      visibility: hidden;
      pointer-events: none;
      box-shadow: none;
    }
    body[data-sidebar-mode="collapsed"] .resize-handle {
      display: none;
    }
    /* 悬浮持久状态：覆盖正文、不挤压布局 */
    body[data-sidebar-mode="floating"] .sidebar {
      z-index: 1200;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
    }
    body[data-sidebar-mode="floating"]:not(.floating-open) .sidebar {
      transform: translateX(-100%);
      visibility: hidden;
      pointer-events: none;
    }
    body[data-sidebar-mode="floating"].floating-open .sidebar {
      transform: translateX(0);
      visibility: visible;
    }
    body[data-sidebar-mode="floating"]:not(.floating-open) .resize-handle {
      display: none;
    }
    /* 目录唤出按钮：鼠标靠近左上角一定距离时显示，移开自动隐藏 */
    .toc-launcher {
      position: fixed;
      top: 20px;
      left: 20px;
      z-index: 1300;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background-color: #f6f8fa;
      color: #24292f;
      font-size: 18px;
      cursor: pointer;
      display: none;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translateY(-6px) scale(0.92);
      transition: opacity 0.18s ease, transform 0.18s ease, visibility 0.18s ease, box-shadow 0.2s ease;
    }
    body[data-sidebar-mode="collapsed"] .toc-launcher,
    body[data-sidebar-mode="floating"]:not(.floating-open) .toc-launcher {
      display: flex;
    }
    body.launcher-visible[data-sidebar-mode="collapsed"] .toc-launcher,
    body.launcher-visible[data-sidebar-mode="floating"]:not(.floating-open) .toc-launcher {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translateY(0) scale(1);
    }
    body.launcher-visible[data-sidebar-mode="collapsed"] .toc-launcher:hover,
    body.launcher-visible[data-sidebar-mode="floating"]:not(.floating-open) .toc-launcher:hover {
      transform: translateY(0) scale(1.08);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    @media (hover: none) {
      body[data-sidebar-mode="collapsed"] .toc-launcher,
      body[data-sidebar-mode="floating"]:not(.floating-open) .toc-launcher {
        opacity: 1;
        visibility: visible;
        pointer-events: auto;
        transform: none;
      }
    }
    /* 自定义右键菜单（替代浏览器原生菜单） */
    .ctx-menu,
    .ctx-submenu {
      position: fixed;
      z-index: 3000;
      min-width: 188px;
      padding: 6px;
      border: 1px solid #d0d7de;
      border-radius: 10px;
      background-color: #ffffff;
      color: #24292f;
      box-shadow: 0 8px 24px rgba(31, 35, 40, 0.18), 0 2px 6px rgba(31, 35, 40, 0.12);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji";
      font-size: 13px;
      line-height: 1.4;
      user-select: none;
      box-sizing: border-box;
    }
    .ctx-menu[hidden] {
      display: none;
    }
    .ctx-item {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      box-sizing: border-box;
      padding: 7px 10px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
      white-space: nowrap;
    }
    .ctx-item:hover,
    .ctx-item:focus-visible {
      background-color: rgba(9, 105, 218, 0.1);
      color: #0969da;
      outline: none;
    }
    .ctx-item.disabled {
      opacity: 0.45;
      cursor: default;
    }
    .ctx-item.disabled:hover {
      background-color: transparent;
      color: inherit;
    }
    .ctx-icon,
    .ctx-check {
      width: 16px;
      text-align: center;
      flex-shrink: 0;
      font-size: 13px;
    }
    .ctx-icon {
      opacity: 0.85;
    }
    .ctx-check {
      color: #0969da;
      visibility: hidden;
    }
    .ctx-check-item.active .ctx-check,
    .ctx-toggle-item.active .ctx-check {
      visibility: visible;
    }
    .ctx-label {
      flex: 1;
    }
    .ctx-arrow {
      flex-shrink: 0;
      font-size: 11px;
      opacity: 0.6;
    }
    .ctx-sep {
      height: 1px;
      margin: 5px 4px;
      background-color: #d0d7de;
    }
    .ctx-group {
      position: relative;
    }
    .ctx-submenu {
      display: block;
      position: absolute;
      left: calc(100% + 10px);
      top: -6px;
      z-index: 3001;
      min-width: 178px;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translateX(-4px);
      transition: opacity 0.14s ease, transform 0.14s ease, visibility 0s linear 0.14s;
    }
    .ctx-group.open > .ctx-submenu {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translateX(0);
      transition: opacity 0.14s ease, transform 0.14s ease, visibility 0s linear 0s;
    }
    /* 子菜单透明桥接区：覆盖主菜单与子菜单之间的间隙，避免鼠标经过时误收起 */
    .ctx-submenu::before {
      content: "";
      position: absolute;
      top: 0;
      bottom: 0;
      left: -16px;
      width: 16px;
    }
    .ctx-submenu.flip {
      left: auto;
      right: calc(100% + 10px);
      transform: translateX(4px);
    }
    .ctx-submenu.flip::before {
      left: auto;
      right: -16px;
    }
    /* エクスポートボタン */
    .export-button {
      position: fixed;
      top: 20px;
      right: 170px;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background-color: #f6f8fa;
      color: #24292f;
      cursor: pointer;
      font-size: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
      transition: all 0.3s ease;
      z-index: 1001;
    }
    .export-button:hover {
      transform: scale(1.1);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    .export-button:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }
    .export-button:disabled:hover {
      transform: none;
    }
    /* スピナーアニメーション（処理中） */
    @keyframes spin {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    .export-button.loading {
      animation: spin 1s linear infinite;
    }
    /* 完了時のカラーアニメーション */
    @keyframes successPulse {
      0%, 100% { background-color: #f6f8fa; }
      50% { background-color: #28a745; }
    }
    @keyframes successPulseDark {
      0%, 100% { background-color: #21262d; }
      50% { background-color: #238636; }
    }
    .export-button.success {
      animation: successPulse 0.6s ease-in-out;
      color: #28a745;
    }
    body[data-theme="dark"] .export-button.success {
      animation: successPulseDark 0.6s ease-in-out;
      color: #3fb950;
    }
    /* 印刷ボタン */
    .print-button {
      position: fixed;
      top: 20px;
      right: 120px;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background-color: #f6f8fa;
      color: #24292f;
      cursor: pointer;
      font-size: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
      transition: all 0.3s ease;
      z-index: 1001;
    }
    .print-button:hover {
      transform: scale(1.1);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    /* ダークモード切り替えボタン */
    .theme-toggle {
      position: fixed;
      top: 20px;
      right: 20px;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background-color: #f6f8fa;
      color: #24292f;
      cursor: pointer;
      font-size: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
      transition: all 0.3s ease;
      z-index: 1001;
    }
    .theme-toggle:hover {
      transform: scale(1.1);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    /* KaTeX切り替えボタン */
    .katex-toggle {
      position: fixed;
      top: 20px;
      right: 70px;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background-color: #f6f8fa;
      color: #57606a;
      cursor: pointer;
      font-size: 9px;
      font-weight: 600;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
      transition: all 0.3s ease;
      z-index: 1001;
      line-height: 1.1;
      padding: 0;
    }
    .katex-toggle:hover {
      transform: scale(1.1);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
    }
    .katex-toggle.enabled {
      background-color: rgba(9, 105, 218, 0.08);
      color: #57606a;
    }
    /* ダークモード用スタイル */
    body[data-theme="dark"] {
      background-color: #0d1117;
    }
    body[data-theme="dark"] .markdown-body {
      color: #c9d1d9;
      background-color: #0d1117;
    }
    body[data-theme="dark"] .markdown-body a {
      color: #58a6ff;
    }
    body[data-theme="dark"] .markdown-body h1,
    body[data-theme="dark"] .markdown-body h2 {
      border-bottom-color: #21262d;
    }
    body[data-theme="dark"] .markdown-body h6 {
      color: #8b949e;
    }
    body[data-theme="dark"] .markdown-body blockquote {
      color: #8b949e;
      border-left-color: #3b434b;
    }
    body[data-theme="dark"] .markdown-body code {
      background-color: rgba(110, 118, 129, 0.4);
    }
    body[data-theme="dark"] .markdown-body pre {
      background-color: #1c2128;
    }
    body[data-theme="dark"] .markdown-body table th {
      background-color: #1c2128;
      border-color: #3b434b;
    }
    body[data-theme="dark"] .markdown-body table td {
      border-color: #3b434b;
    }
    body[data-theme="dark"] .markdown-body table tr {
      background-color: #0d1117;
      border-top-color: #21262d;
    }
    body[data-theme="dark"] .markdown-body table tr:nth-child(2n) {
      background-color: #1c2128;
    }
    body[data-theme="dark"] .markdown-body hr {
      background-color: #21262d;
    }
    body[data-theme="dark"] .markdown-body input[type="checkbox"] {
      background-color: #0d1117;
      border-color: #3b434b;
    }
    body[data-theme="dark"] .markdown-body input[type="checkbox"]:checked {
      background-color: #1f6feb;
      border-color: #1f6feb;
    }
    body[data-theme="dark"] .markdown-body input[type="checkbox"]:hover {
      border-color: #58a6ff;
    }
    body[data-theme="dark"] .sidebar {
      background-color: #161b22;
      border-right-color: #21262d;
    }
    body[data-theme="dark"] .toc-title {
      color: #c9d1d9;
    }
    body[data-theme="dark"] .toc-empty {
      color: #8b949e;
    }
    body[data-theme="dark"] .toc-list a {
      color: #58a6ff;
    }
    body[data-theme="dark"] .toc-list a:hover {
      background-color: rgba(88, 166, 255, 0.1);
    }
    body[data-theme="dark"] .toc-header .toc-title:hover,
    body[data-theme="dark"] .toc-action-btn:hover,
    body[data-theme="dark"] .toc-toggle:hover {
      background-color: rgba(88, 166, 255, 0.15);
    }
    body[data-theme="dark"] .toc-action-btn,
    body[data-theme="dark"] .toc-toggle {
      color: #8b949e;
    }
    body[data-theme="dark"] .toc-action-btn:hover,
    body[data-theme="dark"] .toc-toggle:hover {
      color: #58a6ff;
    }
    body[data-theme="dark"] .toc-launcher {
      background-color: #21262d;
      color: #c9d1d9;
    }
    body[data-theme="dark"] .ctx-menu,
    body[data-theme="dark"] .ctx-submenu {
      background-color: #161b22;
      border-color: #30363d;
      color: #c9d1d9;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55), 0 2px 6px rgba(0, 0, 0, 0.4);
    }
    body[data-theme="dark"] .ctx-sep {
      background-color: #30363d;
    }
    body[data-theme="dark"] .ctx-item:hover,
    body[data-theme="dark"] .ctx-item:focus-visible {
      background-color: rgba(88, 166, 255, 0.15);
      color: #58a6ff;
    }
    body[data-theme="dark"] .ctx-item.disabled:hover {
      background-color: transparent;
      color: inherit;
    }
    body[data-theme="dark"] .ctx-check {
      color: #58a6ff;
    }
    body[data-theme="dark"][data-sidebar-mode="floating"] .sidebar {
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
    }
    body[data-theme="dark"] .export-button {
      background-color: #21262d;
      color: #c9d1d9;
    }
    body[data-theme="dark"] .print-button {
      background-color: #21262d;
      color: #c9d1d9;
    }
    body[data-theme="dark"] .theme-toggle {
      background-color: #21262d;
      color: #c9d1d9;
    }
    body[data-theme="dark"] .katex-toggle {
      background-color: #21262d;
      color: #8b949e;
    }
    body[data-theme="dark"] .katex-toggle.enabled {
      background-color: rgba(88, 166, 255, 0.1);
      color: #8b949e;
    }
    body[data-theme="dark"] .resize-handle:hover::after,
    body[data-theme="dark"] .resize-handle.dragging::after {
      background-color: #58a6ff;
    }
    /* ダークモード用のシンタックスハイライト（GitHub Dark風） */
    body[data-theme="dark"] .hljs {
      color: #c9d1d9;
      background-color: #1c2128 !important;
    }
    /* highlight.jsの全要素の背景色を強制的に透明に */
    body[data-theme="dark"] .hljs,
    body[data-theme="dark"] .hljs *,
    body[data-theme="dark"] .hljs span,
    body[data-theme="dark"] .hljs > *,
    body[data-theme="dark"] pre code.hljs,
    body[data-theme="dark"] pre code.hljs *,
    body[data-theme="dark"] code.hljs,
    body[data-theme="dark"] code.hljs *,
    body[data-theme="dark"] .hljs [class*="hljs-"] {
      background-color: transparent !important;
      background-image: none !important;
    }
    body[data-theme="dark"] .hljs-comment,
    body[data-theme="dark"] .hljs-quote {
      color: #8b949e;
      font-style: italic;
    }
    body[data-theme="dark"] .hljs-keyword,
    body[data-theme="dark"] .hljs-selector-tag,
    body[data-theme="dark"] .hljs-subst {
      color: #ff7b72;
    }
    body[data-theme="dark"] .hljs-number,
    body[data-theme="dark"] .hljs-literal,
    body[data-theme="dark"] .hljs-variable,
    body[data-theme="dark"] .hljs-template-variable,
    body[data-theme="dark"] .hljs-tag .hljs-attr {
      color: #79c0ff;
    }
    body[data-theme="dark"] .hljs-string,
    body[data-theme="dark"] .hljs-doctag {
      color: #a5d6ff;
    }
    body[data-theme="dark"] .hljs-title,
    body[data-theme="dark"] .hljs-section,
    body[data-theme="dark"] .hljs-selector-id {
      color: #d2a8ff;
      font-weight: bold;
    }
    body[data-theme="dark"] .hljs-subst {
      font-weight: normal;
    }
    body[data-theme="dark"] .hljs-type,
    body[data-theme="dark"] .hljs-class .hljs-title {
      color: #ffa657;
    }
    body[data-theme="dark"] .hljs-tag,
    body[data-theme="dark"] .hljs-name,
    body[data-theme="dark"] .hljs-attribute {
      color: #7ee787;
      font-weight: normal;
    }
    body[data-theme="dark"] .hljs-regexp,
    body[data-theme="dark"] .hljs-link {
      color: #a5d6ff;
    }
    body[data-theme="dark"] .hljs-symbol,
    body[data-theme="dark"] .hljs-bullet {
      color: #ffa657;
    }
    body[data-theme="dark"] .hljs-built_in,
    body[data-theme="dark"] .hljs-builtin-name {
      color: #ffa657;
    }
    body[data-theme="dark"] .hljs-meta {
      color: #79c0ff;
    }
    body[data-theme="dark"] .hljs-deletion {
      background-color: #490202 !important;
      color: #ffdcd7;
    }
    body[data-theme="dark"] .hljs-addition {
      background-color: #0f5323 !important;
      color: #aff5b4;
    }
    body[data-theme="dark"] .hljs-emphasis {
      font-style: italic;
    }
    body[data-theme="dark"] .hljs-strong {
      font-weight: bold;
    }
    body[data-theme="dark"] .hljs-formula {
      color: #79c0ff;
    }
    /* ダークモード用のMermaidダイアグラムスタイル */
    body[data-theme="dark"] .mermaid {
      background-color: #ffffff;
    }
    /* ダークモード用のKaTeX数式スタイル */
    body[data-theme="dark"] .katex {
      color: #c9d1d9;
    }
    body[data-theme="dark"] .katex .mord,
    body[data-theme="dark"] .katex .mbin,
    body[data-theme="dark"] .katex .mrel,
    body[data-theme="dark"] .katex .mopen,
    body[data-theme="dark"] .katex .mclose,
    body[data-theme="dark"] .katex .mpunct {
      color: #c9d1d9;
    }
    body[data-theme="dark"] .katex .katex-html {
      color: #c9d1d9;
    }
    /* レスポンシブ対応：小さい画面では目次を非表示 */
    @media (max-width: 1024px) {
      .main-content {
        margin-left: 0 !important;
        max-width: 100% !important;
        padding: 20px;
      }
      .resize-handle {
        display: none !important;
      }
    }
    /* 印刷用スタイル */
    @media print {
      /* ボタンを非表示 */
      .export-button,
      .print-button,
      .theme-toggle,
      .katex-toggle {
        display: none !important;
      }
      /* サイドバーとリサイズハンドルを非表示 */
      .sidebar,
      .resize-handle,
      .toc-launcher,
      .ctx-menu {
        display: none !important;
      }
      /* メインコンテンツをフル幅で表示 */
      .main-content {
        margin-left: 0 !important;
        max-width: 100% !important;
        padding: 0 !important;
      }
      /* ページ区切りを見出しの前で行わない */
      .markdown-body h1,
      .markdown-body h2,
      .markdown-body h3,
      .markdown-body h4,
      .markdown-body h5,
      .markdown-body h6 {
        page-break-after: avoid;
      }
      /* コードブロックやテーブルの途中でページ区切りしない */
      .markdown-body pre,
      .markdown-body table,
      .markdown-body blockquote {
        page-break-inside: avoid;
      }
      .editor-overlay {
        display: none !important;
      }
    }
    /* ===== Markdown 编辑模式（Windows 11 记事本样式 + 源码视图） ===== */
    body.md-editor-open {
      overflow: hidden !important;
    }
    .editor-overlay {
      --np-bg: #ffffff;
      --np-chrome: #eef1f6;
      --np-tab: #ffffff;
      --np-bar: #f7f7f7;
      --np-border: #e3e3e3;
      --np-fg: #1b1b1b;
      --np-fg-muted: #5d5d5d;
      --np-fg-disabled: #a3a3a3;
      --np-hover: rgba(0, 0, 0, 0.055);
      --np-active: rgba(0, 0, 0, 0.09);
      --np-menu: #ffffff;
      --np-menu-shadow: 0 10px 28px rgba(0, 0, 0, 0.16), 0 0 0 1px rgba(0, 0, 0, 0.06);
      --np-accent: #0067c0;
      --np-accent-hover: #1975c5;
      --np-selected: #ededed;
      --np-code-bg: #f4f4f4;
      --np-quote: #666666;
      --np-table-border: #d0d0d0;
      position: fixed;
      inset: 0;
      z-index: 1800;
      display: flex;
      flex-direction: column;
      background-color: var(--np-bg);
      color: var(--np-fg);
      font-family: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif;
      font-size: 14px;
    }
    body[data-theme="dark"] .editor-overlay {
      --np-bg: #202020;
      --np-chrome: #1c1c1c;
      --np-tab: #2b2b2b;
      --np-bar: #272727;
      --np-border: #3a3a3a;
      --np-fg: #f2f2f2;
      --np-fg-muted: #b9b9b9;
      --np-fg-disabled: #6e6e6e;
      --np-hover: rgba(255, 255, 255, 0.07);
      --np-active: rgba(255, 255, 255, 0.11);
      --np-menu: #2d2d2d;
      --np-menu-shadow: 0 10px 28px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.08);
      --np-accent: #2b7cd3;
      --np-accent-hover: #3d8ee0;
      --np-selected: #3a3a3a;
      --np-code-bg: #2d2d2d;
      --np-quote: #b0b0b0;
      --np-table-border: #4a4a4a;
    }
    /* --- 标签栏 --- */
    .editor-tabstrip {
      display: flex;
      align-items: flex-end;
      gap: 4px;
      padding: 7px 10px 0;
      background-color: var(--np-chrome);
      flex-shrink: 0;
    }
    .editor-tab {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 34px;
      min-width: 170px;
      max-width: 280px;
      padding: 0 4px 0 12px;
      background-color: var(--np-tab);
      border-radius: 8px 8px 0 0;
      color: var(--np-fg);
      font-size: 12.5px;
      box-sizing: border-box;
    }
    .editor-tab-icon {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #2f6fd0;
    }
    body[data-theme="dark"] .editor-tab-icon {
      color: #6ea8ff;
    }
    .editor-tab-name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .editor-tab-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background-color: var(--np-accent);
      flex-shrink: 0;
      display: none;
    }
    .editor-tab[data-dirty="1"] .editor-tab-dot {
      display: block;
    }
    .editor-tab-close {
      width: 24px;
      height: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--np-fg-muted);
      cursor: pointer;
      flex-shrink: 0;
      padding: 0;
    }
    .editor-tab-close:hover {
      background-color: var(--np-hover);
      color: var(--np-fg);
    }
    /* --- 菜单栏 + 工具栏 --- */
    .editor-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 44px;
      padding: 0 10px;
      background-color: var(--np-bar);
      border-bottom: 1px solid var(--np-border);
      flex-shrink: 0;
      position: relative;
      z-index: 5;
    }
    .editor-menubar {
      display: flex;
      align-items: center;
      gap: 2px;
      flex: 1 1 0;
      min-width: 0;
    }
    .editor-menubtn {
      height: 30px;
      padding: 0 10px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--np-fg);
      font: inherit;
      font-size: 13px;
      cursor: pointer;
      white-space: nowrap;
    }
    .editor-menubtn:hover {
      background-color: var(--np-hover);
    }
    .editor-menubtn[aria-expanded="true"] {
      background-color: var(--np-active);
    }
    .editor-toolbar {
      display: flex;
      flex-wrap: nowrap;
      align-items: center;
      gap: 2px;
      flex: 0 0 auto;
      padding: 0;
      border: 0;
      background: transparent;
    }
    .editor-toolbar[hidden] {
      display: none !important;
    }
    .editor-tool {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      min-width: 32px;
      height: 32px;
      padding: 0 6px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--np-fg);
      font: inherit;
      font-size: 14px;
      line-height: 1;
      cursor: pointer;
      white-space: nowrap;
    }
    .editor-tool:hover {
      background-color: var(--np-hover);
    }
    .editor-tool:active,
    .editor-tool[aria-expanded="true"] {
      background-color: var(--np-active);
    }
    .editor-tool svg {
      display: block;
    }
    .editor-tool .np-h1-label {
      font-size: 13.5px;
      font-weight: 600;
      letter-spacing: 0.2px;
    }
    .editor-tool .np-chevron {
      margin-left: 1px;
      color: var(--np-fg-muted);
      display: inline-flex;
      align-items: center;
    }
    .editor-tool .np-glyph {
      display: inline-block;
      line-height: 1;
      font-size: 15px;
    }
    .editor-tool .np-glyph.bold {
      font-weight: 700;
      font-family: "Segoe UI", "Microsoft YaHei UI", sans-serif;
    }
    .editor-tool .np-glyph.italic {
      font-family: Georgia, "Times New Roman", serif;
      font-style: italic;
      font-weight: 500;
      font-size: 16px;
    }
    .editor-tool .np-glyph.strike {
      text-decoration: line-through;
      font-family: "Segoe UI", "Microsoft YaHei UI", sans-serif;
      font-weight: 500;
    }
    .editor-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      flex: 1 1 0;
      min-width: 0;
    }
    .editor-status {
      font-size: 12px;
      color: var(--np-fg-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
      min-width: 0;
    }
    .editor-status[data-state="saved"] { color: #0f7b0f; }
    body[data-theme="dark"] .editor-status[data-state="saved"] { color: #6ccb5f; }
    .editor-status[data-state="dirty"],
    .editor-status[data-state="authorizing"],
    .editor-status[data-state="unauthorized"] { color: #9d5d00; }
    body[data-theme="dark"] .editor-status[data-state="dirty"],
    body[data-theme="dark"] .editor-status[data-state="authorizing"],
    body[data-theme="dark"] .editor-status[data-state="unauthorized"] { color: #e0a44b; }
    .editor-status[data-state="error"] { color: #c42b1c; }
    body[data-theme="dark"] .editor-status[data-state="error"] { color: #ff6b5e; }
    .editor-btn {
      height: 30px;
      padding: 0 14px;
      box-sizing: border-box;
      border-radius: 4px;
      border: 1px solid rgba(0, 0, 0, 0.12);
      background-color: var(--np-bg, #ffffff);
      color: var(--np-fg, #1b1b1b);
      font-family: inherit;
      font-size: 13px;
      line-height: 1;
      cursor: pointer;
      flex-shrink: 0;
    }
    .editor-btn:hover {
      background-color: var(--np-hover, rgba(0, 0, 0, 0.055));
    }
    body[data-theme="dark"] .editor-btn {
      background-color: #2d2d2d;
      border-color: rgba(255, 255, 255, 0.14);
      color: #f2f2f2;
    }
    body[data-theme="dark"] .editor-btn:hover {
      background-color: #383838;
    }
    .editor-btn.primary {
      background-color: var(--np-accent, #0067c0);
      border-color: var(--np-accent, #0067c0);
      color: #ffffff;
    }
    .editor-btn.primary:hover {
      background-color: var(--np-accent-hover, #1975c5);
      border-color: var(--np-accent-hover, #1975c5);
    }
    body[data-theme="dark"] .editor-btn.primary {
      background-color: #2b7cd3;
      border-color: #2b7cd3;
      color: #ffffff;
    }
    body[data-theme="dark"] .editor-btn.primary:hover {
      background-color: #3d8ee0;
      border-color: #3d8ee0;
    }
    /* --- 弹出菜单 --- */
    .np-menu {
      position: fixed;
      z-index: 2400;
      min-width: 168px;
      max-width: 360px;
      padding: 4px;
      box-sizing: border-box;
      border-radius: 8px;
      background-color: var(--np-menu);
      color: var(--np-fg);
      box-shadow: var(--np-menu-shadow);
      font-size: 13.5px;
      font-family: inherit;
      user-select: none;
    }
    .np-menu-item {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      min-height: 32px;
      padding: 0 10px;
      box-sizing: border-box;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
      white-space: nowrap;
      position: relative;
    }
    .np-menu-item:hover:not([disabled]) {
      background-color: var(--np-hover);
    }
    .np-menu-item[disabled] {
      color: var(--np-fg-disabled);
      cursor: default;
    }
    .np-menu-item .np-shortcut {
      margin-left: auto;
      padding-left: 28px;
      font-size: 12px;
      color: var(--np-fg-muted);
    }
    .np-menu-item .np-check {
      width: 16px;
      height: 16px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .np-menu-item .np-arrow {
      margin-left: auto;
      padding-left: 20px;
      display: inline-flex;
      color: var(--np-fg-muted);
    }
    .np-menu-sep {
      height: 1px;
      margin: 4px 6px;
      background-color: var(--np-border);
    }
    /* 段落样式菜单（标题 / 副标题 / 节 / 小节 / 正文） */
    .np-menu.np-style-menu {
      min-width: 256px;
      padding: 6px 0;
    }
    .np-style-item {
      display: flex;
      align-items: center;
      width: 100%;
      box-sizing: border-box;
      padding: 10px 24px;
      border: 0;
      background: transparent;
      color: var(--np-fg);
      text-align: left;
      cursor: pointer;
      font-family: inherit;
      line-height: 1.25;
      position: relative;
      white-space: nowrap;
    }
    .np-style-item:hover {
      background-color: var(--np-hover);
    }
    .np-style-item.is-active {
      background-color: var(--np-selected);
    }
    .np-style-item.is-active::before {
      content: "";
      position: absolute;
      left: 6px;
      top: 50%;
      transform: translateY(-50%);
      width: 3px;
      height: 18px;
      border-radius: 2px;
      background-color: var(--np-accent);
    }
    .np-style-item[data-level="1"] { font-size: 30px; font-weight: 700; }
    .np-style-item[data-level="2"] { font-size: 25px; font-weight: 600; color: #4a4a4a; }
    .np-style-item[data-level="3"] { font-size: 21px; font-weight: 700; }
    .np-style-item[data-level="4"] { font-size: 17px; font-weight: 600; }
    .np-style-item[data-level="5"] { font-size: 15px; font-weight: 600; }
    .np-style-item[data-level="6"] { font-size: 14px; font-weight: 600; }
    .np-style-item[data-level="0"] { font-size: 14px; font-weight: 400; }
    body[data-theme="dark"] .np-style-item[data-level="2"] { color: #cfcfcf; }
    /* 表格选择网格 */
    .np-menu.np-table-menu {
      padding: 12px 12px 6px;
      min-width: 0;
      background-color: #f3f3f3;
    }
    body[data-theme="dark"] .np-menu.np-table-menu {
      background-color: #2c2c2c;
    }
    .np-table-grid {
      display: grid;
      grid-template-columns: repeat(5, 28px);
      gap: 6px;
      padding: 2px 2px 12px;
    }
    .np-table-cell {
      width: 28px;
      height: 28px;
      padding: 0;
      box-sizing: border-box;
      border: 1px solid #8f8f8f;
      border-radius: 4px;
      background-color: transparent;
      cursor: pointer;
    }
    body[data-theme="dark"] .np-table-cell {
      border-color: #8a8a8a;
    }
    .np-table-cell.is-sel {
      background-color: rgba(0, 103, 192, 0.22);
      border-color: var(--np-accent);
    }
    body[data-theme="dark"] .np-table-cell.is-sel {
      background-color: rgba(110, 168, 255, 0.28);
      border-color: #6ea8ff;
    }
    /* --- 正文编辑区 --- */
    .editor-scroll {
      flex: 1;
      min-height: 0;
      overflow: auto;
      background-color: var(--np-bg);
    }
    .editor-rich {
      box-sizing: border-box;
      min-height: 100%;
      max-width: none;
      margin: 0;
      padding: 18px 28px 96px;
      outline: none;
      background-color: transparent;
      color: var(--np-fg);
      caret-color: var(--np-fg);
      cursor: text;
      word-wrap: break-word;
      font-family: inherit;
      font-size: 15px;
      line-height: 1.65;
    }
    .editor-rich[hidden],
    .editor-source[hidden] {
      display: none !important;
    }
    .editor-rich .wys-block {
      margin: 0 0 8px;
      padding: 0;
      border-radius: 0;
    }
    /* 空行块：真实可编辑元素，点击即可放置光标 */
    .editor-rich .wys-block.wys-tight {
      margin-bottom: 0;
    }
    .editor-rich .wys-block.wys-blank {
      margin: 0;
      min-height: 1.65em;
    }
    .editor-rich .wys-block.wys-blank > p {
      margin: 0;
    }
    .editor-rich .wys-block:focus {
      outline: none;
    }
    .editor-rich > .wys-block > :first-child {
      margin-top: 0;
    }
    .editor-rich > .wys-block > :last-child {
      margin-bottom: 0;
    }
    .editor-rich h1 {
      font-size: 28px;
      font-weight: 700;
      line-height: 1.3;
      margin: 18px 0 10px;
      padding: 0;
      border: 0;
    }
    .editor-rich h2 {
      font-size: 24px;
      font-weight: 600;
      line-height: 1.3;
      margin: 16px 0 9px;
      padding: 0;
      border: 0;
    }
    .editor-rich h3 {
      font-size: 20px;
      font-weight: 700;
      line-height: 1.35;
      margin: 14px 0 8px;
      padding: 0;
      border: 0;
    }
    .editor-rich h4 { font-size: 17px; font-weight: 600; margin: 12px 0 7px; }
    .editor-rich h5 { font-size: 15px; font-weight: 600; margin: 12px 0 6px; }
    .editor-rich h6 { font-size: 14px; font-weight: 600; margin: 12px 0 6px; color: var(--np-fg-muted); }
    .editor-rich p { margin: 0 0 10px; }
    .editor-rich ul,
    .editor-rich ol { margin: 0 0 10px; padding-left: 28px; }
    .editor-rich li { margin: 2px 0; }
    .editor-rich blockquote {
      margin: 0 0 10px;
      padding: 2px 0 2px 12px;
      border-left: 3px solid var(--np-border);
      color: var(--np-quote);
      font-style: normal;
      background: transparent;
    }
    .editor-rich code {
      font-family: Consolas, "Cascadia Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.92em;
      background-color: var(--np-code-bg);
      padding: 1px 4px;
      border-radius: 3px;
    }
    .editor-rich pre {
      background-color: var(--np-code-bg);
      padding: 12px 14px;
      border-radius: 6px;
      overflow: auto;
      white-space: pre-wrap;
    }
    .editor-rich pre code {
      background: transparent;
      padding: 0;
      font-size: 13.5px;
    }
    .editor-rich table {
      display: table;
      width: auto;
      max-width: 100%;
      border-collapse: collapse;
      margin: 6px 0 12px;
    }
    .editor-rich th,
    .editor-rich td {
      border: 1px solid var(--np-table-border);
      padding: 6px 12px;
    }
    .editor-rich th {
      background-color: var(--np-code-bg);
      font-weight: 600;
    }
    .editor-rich hr {
      border: 0;
      border-top: 1px solid var(--np-border);
      margin: 16px 0;
    }
    .editor-rich a {
      color: var(--np-accent);
    }
    .editor-source {
      display: block;
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      min-height: 100%;
      margin: 0;
      padding: 18px 28px 96px;
      border: 0;
      outline: none;
      resize: none;
      background-color: transparent;
      color: var(--np-fg);
      font-family: Consolas, "Cascadia Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 14px;
      line-height: 1.65;
      tab-size: 2;
      caret-color: var(--np-fg);
    }
    /* --- 弹窗 --- */
    .editor-modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 3100;
      display: flex;
      align-items: center;
      justify-content: center;
      background-color: rgba(0, 0, 0, 0.38);
      padding: 20px;
    }
    .editor-modal {
      min-width: 300px;
      max-width: 440px;
      box-sizing: border-box;
      padding: 20px 22px 18px;
      border-radius: 8px;
      background-color: #ffffff;
      color: #1b1b1b;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.30);
      font-family: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif;
      font-size: 14px;
    }
    body[data-theme="dark"] .editor-modal {
      background-color: #2b2b2b;
      color: #f2f2f2;
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
    .editor-modal-msg {
      margin: 0 0 12px;
      line-height: 1.55;
      word-break: break-word;
    }
    .editor-modal-input {
      box-sizing: border-box;
      width: 100%;
      margin: 0 0 14px;
      padding: 7px 9px;
      border: 1px solid #c9c9c9;
      border-radius: 4px;
      background-color: #ffffff;
      color: #1b1b1b;
      font-size: 14px;
      font-family: inherit;
      outline: none;
    }
    .editor-modal-input:focus {
      border-color: #0067c0;
      box-shadow: 0 0 0 2px rgba(0, 103, 192, 0.2);
    }
    body[data-theme="dark"] .editor-modal-input {
      background-color: #1f1f1f;
      border-color: #4a4a4a;
      color: #f2f2f2;
    }
    body[data-theme="dark"] .editor-modal-input:focus {
      border-color: #6ea8ff;
    }
    .editor-modal-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
    /* --- 链接对话框（Windows 11 记事本样式） --- */
    .editor-modal.np-link-modal {
      width: 468px;
      min-width: 0;
      max-width: 100%;
      padding: 0;
      border-radius: 12px;
      overflow: hidden;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(0, 0, 0, 0.06);
    }
    .np-link-body {
      padding: 26px 30px 24px;
    }
    .np-link-title {
      margin: 0 0 20px;
      font-size: 24px;
      font-weight: 500;
      line-height: 1.25;
    }
    .np-field {
      display: block;
      margin: 0 0 18px;
    }
    .np-field:last-child {
      margin-bottom: 0;
    }
    .np-field-label {
      display: block;
      margin: 0 0 7px;
      font-size: 15px;
      line-height: 1.3;
    }
    .np-field-input {
      display: block;
      box-sizing: border-box;
      width: 100%;
      height: 42px;
      margin: 0;
      padding: 0 13px;
      border: 1px solid #d2d2d2;
      border-bottom-color: #8f8f8f;
      border-radius: 6px;
      background-color: #ffffff;
      color: #1b1b1b;
      font-family: inherit;
      font-size: 15px;
      outline: none;
    }
    .np-field-input::placeholder {
      color: #8a8a8a;
      opacity: 1;
    }
    .np-field-input:hover {
      background-color: #fbfbfb;
    }
    .np-field-input:focus {
      border-color: #1b1b1b;
      border-bottom-color: #0067c0;
      box-shadow: inset 0 -1px 0 #0067c0;
    }
    .np-link-actions {
      display: flex;
      gap: 12px;
      padding: 18px 24px;
      border-top: 1px solid #e4e4e4;
      background-color: #f3f3f3;
    }
    .np-link-btn {
      flex: 1 1 0;
      height: 42px;
      padding: 0 12px;
      border: 1px solid #c9c9c9;
      border-radius: 4px;
      background-color: #ffffff;
      color: #1b1b1b;
      font-family: inherit;
      font-size: 15px;
      cursor: pointer;
    }
    .np-link-btn:hover {
      background-color: #f8f8f8;
    }
    .np-link-btn.primary {
      border-color: #0067c0;
      background-color: #0067c0;
      color: #ffffff;
    }
    .np-link-btn.primary:hover {
      border-color: #1975c5;
      background-color: #1975c5;
    }
    .np-link-btn.primary:disabled,
    .np-link-btn.primary:disabled:hover {
      border-color: #c6c6c6;
      background-color: #c6c6c6;
      color: #ffffff;
      cursor: default;
    }
    body[data-theme="dark"] .editor-modal.np-link-modal {
      background-color: #2b2b2b;
      color: #f2f2f2;
    }
    body[data-theme="dark"] .np-field-input {
      border-color: #4a4a4a;
      border-bottom-color: #7a7a7a;
      background-color: #1f1f1f;
      color: #f2f2f2;
    }
    body[data-theme="dark"] .np-field-input::placeholder {
      color: #9a9a9a;
    }
    body[data-theme="dark"] .np-field-input:hover {
      background-color: #242424;
    }
    body[data-theme="dark"] .np-field-input:focus {
      border-color: #f2f2f2;
      border-bottom-color: #6ea8ff;
      box-shadow: inset 0 -1px 0 #6ea8ff;
    }
    body[data-theme="dark"] .np-link-actions {
      border-top-color: #3a3a3a;
      background-color: #252525;
    }
    body[data-theme="dark"] .np-link-btn {
      border-color: rgba(255, 255, 255, 0.16);
      background-color: #2d2d2d;
      color: #f2f2f2;
    }
    body[data-theme="dark"] .np-link-btn:hover {
      background-color: #383838;
    }
    body[data-theme="dark"] .np-link-btn.primary {
      border-color: #2b7cd3;
      background-color: #2b7cd3;
      color: #ffffff;
    }
    body[data-theme="dark"] .np-link-btn.primary:hover {
      border-color: #3d8ee0;
      background-color: #3d8ee0;
    }
    body[data-theme="dark"] .np-link-btn.primary:disabled,
    body[data-theme="dark"] .np-link-btn.primary:disabled:hover {
      border-color: #4a4a4a;
      background-color: #4a4a4a;
      color: #8a8a8a;
    }
  </style>
</head>
<body data-theme="${savedTheme}">
  <button class="toc-launcher" type="button" title="${chrome.i18n.getMessage('tocExpand')}" aria-label="${chrome.i18n.getMessage('tocExpand')}">☰</button>
  <div class="sidebar">
    ${result.toc}
  </div>
  <div class="resize-handle"></div>
  <div class="main-content">
    <article class="markdown-body">
      ${result.content}
    </article>
  </div>
</body>
</html>
  `;

  // サイドバーのスクロールイベント制御
  // 左ペイン（目次）でのスクロールが右ペイン（メインコンテンツ）に伝播しないようにする
  const sidebar = document.querySelector('.sidebar');
  if (sidebar) {
    sidebar.addEventListener('wheel', function(e) {
      // 現在のスクロール位置を取得
      const scrollTop = sidebar.scrollTop;
      const scrollHeight = sidebar.scrollHeight;
      const clientHeight = sidebar.clientHeight;
      const deltaY = e.deltaY;

      // スクロール可能かどうかを判定
      const canScrollDown = scrollTop + clientHeight < scrollHeight - 1; // 1pxの余裕を持たせる
      const canScrollUp = scrollTop > 1; // 1pxの余裕を持たせる

      // 下方向スクロール時
      if (deltaY > 0) {
        if (canScrollDown) {
          // スクロール可能な場合は、イベント伝播だけを停止
          e.stopPropagation();
        } else {
          // スクロールできない場合は、イベント自体を停止
          e.preventDefault();
          e.stopPropagation();
        }
      }
      // 上方向スクロール時
      else if (deltaY < 0) {
        if (canScrollUp) {
          // スクロール可能な場合は、イベント伝播だけを停止
          e.stopPropagation();
        } else {
          // スクロールできない場合は、イベント自体を停止
          e.preventDefault();
          e.stopPropagation();
        }
      }
    }, { passive: false }); // passive: falseでpreventDefault()を有効化
  }

  // ===== ディレクトリ（TOC）折りたたみ・三态サイドバー制御 =====
  (function initTocSidebarController() {
    const sidebarEl = document.querySelector('.sidebar');
    const mainEl = document.querySelector('.main-content');
    const handleEl = document.querySelector('.resize-handle');
    const tocNav = document.querySelector('.sidebar .toc');
    const launcherEl = document.querySelector('.toc-launcher');
    if (!sidebarEl || !mainEl || !tocNav) return;

    const readStorage = (key, fallback) => {
      try {
        const value = localStorage.getItem(key);
        return value === null ? fallback : value;
      } catch (error) {
        return fallback;
      }
    };
    const writeStorage = (key, value) => {
      try { localStorage.setItem(key, value); } catch (error) { /* 無視 */ }
    };

    const MODES = ['docked', 'floating', 'collapsed'];
    const MIN_WIDTH = 150;
    const MAX_WIDTH = 600;
    const AUTO_MIN_WIDTH = 200;
    const AUTO_MAX_WIDTH = 560;

    let widthMode = readStorage('markdown-sidebar-width-mode', 'auto');
    if (widthMode !== 'manual' && widthMode !== 'auto') widthMode = 'auto';
    let width = parseInt(readStorage('markdown-sidebar-width', '280'), 10);
    if (isNaN(width) || width < MIN_WIDTH || width > MAX_WIDTH) width = 280;

    const savedMode = readStorage('markdown-sidebar-mode', null);
    let mode = savedMode || 'docked';
    if (MODES.indexOf(mode) === -1) mode = 'docked';
    if (savedMode === null && window.innerWidth <= 1024) mode = 'collapsed';

    let pinned = readStorage('markdown-sidebar-pinned', 'true') !== 'false';
    let floatingOpen = false;
    let prevMode = readStorage('markdown-sidebar-prev-mode', 'docked');
    if (prevMode !== 'docked' && prevMode !== 'floating') prevMode = 'docked';

    const labelSource = tocNav.querySelector('.toc-header') || tocNav;
    const labels = {
      collapse: labelSource.dataset.labelCollapse || 'Collapse',
      expand: labelSource.dataset.labelExpand || 'Expand',
      float: labelSource.dataset.labelFloat || 'Float',
      dock: labelSource.dataset.labelDock || 'Dock',
      pin: labelSource.dataset.labelPin || 'Pin',
      unpin: labelSource.dataset.labelUnpin || 'Unpin',
      resize: labelSource.dataset.labelResize || 'Drag to resize, double-click to reset'
    };

    const floatBtn = tocNav.querySelector('.toc-float-btn');
    const pinBtn = tocNav.querySelector('.toc-pin-btn');
    const collapseBtn = tocNav.querySelector('.toc-collapse-btn');
    const titleEl = tocNav.querySelector('.toc-title');

    const clampWidth = (value) => {
      const maxByViewport = Math.max(MIN_WIDTH, window.innerWidth - 40);
      return Math.max(MIN_WIDTH, Math.min(value, MAX_WIDTH, maxByViewport));
    };
    const getLinkIndent = (link) => {
      let indent = 0;
      let item = link.closest('.toc-item');
      while (item && item !== tocNav) {
        const marginLeft = parseFloat(item.style.marginLeft);
        if (!isNaN(marginLeft)) indent += marginLeft;
        const parentList = item.parentElement;
        if (parentList && parentList.classList && parentList.classList.contains('toc-sublist')) {
          const paddingLeft = parseFloat(getComputedStyle(parentList).paddingLeft);
          if (!isNaN(paddingLeft)) indent += paddingLeft;
        }
        item = parentList ? parentList.closest('.toc-item') : null;
      }
      return indent;
    };
    const computeAutoWidth = () => {
      const links = tocNav.querySelectorAll('.toc-list a');
      if (!links.length) return 280;
      const linkStyle = getComputedStyle(links[0]);
      const measurer = document.createElement('span');
      measurer.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;white-space:nowrap;pointer-events:none;';
      measurer.style.fontFamily = linkStyle.fontFamily;
      measurer.style.fontSize = linkStyle.fontSize;
      measurer.style.fontWeight = linkStyle.fontWeight;
      measurer.style.letterSpacing = linkStyle.letterSpacing;
      document.body.appendChild(measurer);
      let required = 0;
      links.forEach((link) => {
        measurer.textContent = link.textContent || '';
        const textWidth = measurer.getBoundingClientRect().width;
        const rowWidth = getLinkIndent(link) + 22 + 12 + textWidth;
        if (rowWidth > required) required = rowWidth;
      });
      const titleElForMeasure = tocNav.querySelector('.toc-title');
      if (titleElForMeasure) {
        const titleStyle = getComputedStyle(titleElForMeasure);
        measurer.style.fontFamily = titleStyle.fontFamily;
        measurer.style.fontSize = titleStyle.fontSize;
        measurer.style.fontWeight = titleStyle.fontWeight;
        measurer.style.letterSpacing = titleStyle.letterSpacing;
        measurer.textContent = titleElForMeasure.textContent || '';
        const headerWidth = measurer.getBoundingClientRect().width + 98;
        if (headerWidth > required) required = headerWidth;
      }
      document.body.removeChild(measurer);
      const total = required + 60 + 8;
      return Math.max(AUTO_MIN_WIDTH, Math.min(AUTO_MAX_WIDTH, Math.ceil(total)));
    };
    const getClampedWidth = () => {
      const desired = widthMode === 'manual' ? width : computeAutoWidth();
      return clampWidth(desired);
    };

    const updateButtons = () => {
      if (floatBtn) {
        floatBtn.textContent = mode === 'floating' ? '⇤' : '⧉';
        floatBtn.title = mode === 'floating' ? labels.dock : labels.float;
        floatBtn.setAttribute('aria-label', floatBtn.title);
      }
      if (pinBtn) {
        pinBtn.style.display = mode === 'floating' ? 'inline-flex' : 'none';
        pinBtn.textContent = pinned ? '📌' : '📍';
        pinBtn.title = pinned ? labels.unpin : labels.pin;
        pinBtn.setAttribute('aria-label', pinBtn.title);
      }
      if (collapseBtn) {
        collapseBtn.title = labels.collapse;
        collapseBtn.setAttribute('aria-label', labels.collapse);
      }
      if (titleEl) titleEl.title = labels.collapse;
      if (launcherEl) {
        launcherEl.title = labels.expand;
        launcherEl.setAttribute('aria-label', labels.expand);
      }
    };

    const applyLayout = () => {
      const clamped = getClampedWidth();
      const narrow = window.innerWidth <= 1024;
      document.body.setAttribute('data-sidebar-mode', mode);
      document.body.classList.toggle('floating-pinned', mode === 'floating' && pinned);
      document.body.classList.toggle('floating-open', mode === 'floating' && (pinned || floatingOpen));

      sidebarEl.style.width = clamped + 'px';
      sidebarEl.style.transform = '';
      sidebarEl.style.visibility = '';
      sidebarEl.style.pointerEvents = '';
      if (handleEl) {
        handleEl.style.left = clamped + 'px';
        handleEl.style.display = (narrow || mode === 'collapsed') ? 'none' : '';
        handleEl.title = labels.resize;
        handleEl.setAttribute('aria-label', labels.resize);
      }

      if (mode === 'docked' && !narrow) {
        mainEl.style.marginLeft = clamped + 'px';
        mainEl.style.maxWidth = 'calc(100% - ' + clamped + 'px)';
      } else {
        mainEl.style.marginLeft = '0px';
        mainEl.style.maxWidth = '100%';
      }
      updateButtons();
    };

    const setMode = (nextMode) => {
      if (nextMode === 'collapsed') {
        if (mode === 'docked' || mode === 'floating') {
          prevMode = mode;
          writeStorage('markdown-sidebar-prev-mode', prevMode);
        }
      } else {
        floatingOpen = false;
      }
      mode = nextMode;
      writeStorage('markdown-sidebar-mode', mode);
      applyLayout();
    };

    let closeTimer = null;
    let isResizing = false;
    const openFloating = () => {
      if (mode !== 'floating' || pinned) return;
      floatingOpen = true;
      document.body.classList.add('floating-open');
    };
    const scheduleCloseFloating = () => {
      if (mode !== 'floating' || pinned || isResizing) return;
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (mode !== 'floating' || pinned || isResizing) return;
        floatingOpen = false;
        document.body.classList.remove('floating-open');
        hideLauncherIfPointerAway();
      }, 260);
    };

    const toggleFloatingPin = () => {
      if (mode !== 'floating') return;
      pinned = !pinned;
      floatingOpen = pinned;
      writeStorage('markdown-sidebar-pinned', pinned ? 'true' : 'false');
      applyLayout();
    };

    // 目录唤出按钮：鼠标靠近左上角一定距离时显示，移开自动隐藏
    const LAUNCHER_TRIGGER_DISTANCE = 80;
    const LAUNCHER_HIDE_DELAY = 260;
    // 桌面横版下，鼠标移到屏幕左侧边缘区域即可展开「悬浮跟随」目录
    const LEFT_EDGE_TRIGGER_WIDTH = 24;
    const isDesktopLandscape = () => {
      return window.innerWidth > window.innerHeight && window.innerWidth > 1024;
    };
    let launcherHideTimer = null;
    let lastPointerX = -1;
    let lastPointerY = -1;

    const isLauncherAvailable = () => {
      return mode === 'collapsed' || (mode === 'floating' && !pinned && !floatingOpen);
    };
    const isPointerNearLauncher = (x, y) => {
      if (!launcherEl || x < 0 || y < 0) return false;
      const rect = launcherEl.getBoundingClientRect();
      const dx = Math.max(rect.left - x, 0, x - rect.right);
      const dy = Math.max(rect.top - y, 0, y - rect.bottom);
      return Math.sqrt(dx * dx + dy * dy) <= LAUNCHER_TRIGGER_DISTANCE;
    };
    const showLauncher = () => {
      if (!launcherEl) return;
      clearTimeout(launcherHideTimer);
      document.body.classList.add('launcher-visible');
    };
    const hideLauncher = () => {
      clearTimeout(launcherHideTimer);
      document.body.classList.remove('launcher-visible');
    };
    const scheduleHideLauncher = () => {
      clearTimeout(launcherHideTimer);
      launcherHideTimer = setTimeout(() => {
        if (launcherEl && launcherEl.matches && launcherEl.matches(':hover')) return;
        document.body.classList.remove('launcher-visible');
      }, LAUNCHER_HIDE_DELAY);
    };
    function hideLauncherIfPointerAway() {
      if (!isPointerNearLauncher(lastPointerX, lastPointerY)) {
        document.body.classList.remove('launcher-visible');
      }
    }
    document.addEventListener('mousemove', (e) => {
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      if (!launcherEl) return;
      if (mode === 'floating' && !pinned && isDesktopLandscape() && e.clientX <= LEFT_EDGE_TRIGGER_WIDTH) {
        clearTimeout(closeTimer);
        openFloating();
      }
      if (!isLauncherAvailable()) {
        document.body.classList.remove('launcher-visible');
        return;
      }
      if (isPointerNearLauncher(e.clientX, e.clientY)) {
        showLauncher();
      } else if (document.body.classList.contains('launcher-visible')) {
        scheduleHideLauncher();
      }
    }, { passive: true });
    document.documentElement.addEventListener('mouseleave', () => {
      lastPointerX = -1;
      lastPointerY = -1;
      scheduleHideLauncher();
    });
    if (launcherEl) {
      launcherEl.addEventListener('mouseenter', () => {
        if (isLauncherAvailable()) showLauncher();
      });
      launcherEl.addEventListener('mouseleave', scheduleHideLauncher);
      launcherEl.addEventListener('focus', () => {
        if (isLauncherAvailable()) showLauncher();
      });
      launcherEl.addEventListener('blur', scheduleHideLauncher);
    }

    // 其他模块（自定义右键菜单）から目录状態を操作するためのAPI
    window.__localMarkdownViewerToc = {
      getState: () => {
        return { mode: mode, pinned: pinned, floatingOpen: floatingOpen };
      },
      applyState: (targetMode, targetPinned) => {
        if (MODES.indexOf(targetMode) === -1) return;
        if (targetMode === 'floating') {
          const nextPinned = targetPinned !== false;
          pinned = nextPinned;
          floatingOpen = nextPinned;
          writeStorage('markdown-sidebar-pinned', pinned ? 'true' : 'false');
          if (mode === 'floating') {
            applyLayout();
          } else {
            mode = 'floating';
            writeStorage('markdown-sidebar-mode', mode);
            applyLayout();
          }
          return;
        }
        if (targetMode === 'collapsed') {
          setMode('collapsed');
          return;
        }
        setMode('docked');
      }
    };

    if (titleEl) {
      const onTitleActivate = () => {
        if (mode === 'docked') {
          setMode('collapsed');
        } else if (mode === 'floating') {
          toggleFloatingPin();
        }
      };
      titleEl.addEventListener('click', onTitleActivate);
      titleEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onTitleActivate();
        }
      });
    }

    if (floatBtn) {
      floatBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (mode === 'floating') {
          setMode('docked');
        } else {
          pinned = true;
          floatingOpen = true;
          writeStorage('markdown-sidebar-pinned', 'true');
          mode = 'floating';
          writeStorage('markdown-sidebar-mode', mode);
          applyLayout();
        }
      });
    }

    if (pinBtn) {
      pinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFloatingPin();
      });
    }

    if (collapseBtn) {
      collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (mode === 'collapsed') {
          setMode(prevMode);
        } else {
          setMode('collapsed');
        }
      });
    }

    if (launcherEl) {
      launcherEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (mode === 'collapsed') {
          setMode(prevMode);
        } else if (mode === 'floating') {
          openFloating();
        }
      });
      launcherEl.addEventListener('mouseenter', () => {
        if (mode === 'floating' && !pinned) {
          clearTimeout(closeTimer);
          openFloating();
        }
      });
      launcherEl.addEventListener('mouseleave', scheduleCloseFloating);
    }

    sidebarEl.addEventListener('mouseenter', () => {
      if (mode === 'floating' && !pinned) {
        clearTimeout(closeTimer);
        openFloating();
      }
    });
    sidebarEl.addEventListener('mouseleave', scheduleCloseFloating);

    // ディレクトリ項目の折りたたみ
    const saveCollapsedState = () => {
      const ids = [];
      tocNav.querySelectorAll('.toc-item.has-children.collapsed').forEach((item) => {
        if (item.dataset.target) ids.push(item.dataset.target);
      });
      writeStorage('markdown-toc-collapsed', JSON.stringify(ids));
    };
    const toggleItem = (item) => {
      const collapsed = item.classList.toggle('collapsed');
      const toggle = item.querySelector(':scope > .toc-row > .toc-toggle');
      if (toggle) toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      saveCollapsedState();
    };
    tocNav.addEventListener('click', (e) => {
      const toggle = e.target.closest('.toc-toggle');
      if (toggle) {
        const item = toggle.closest('.toc-item');
        if (item) {
          e.preventDefault();
          e.stopPropagation();
          toggleItem(item);
        }
        return;
      }
      const link = e.target.closest('.toc-list a');
      if (link) {
        // タイトルクリックで折りたたみ＋アンカー移動（デフォルト動作は維持）
        const item = link.closest('.toc-item.has-children');
        if (item) toggleItem(item);
      }
    });

    // サイドバー幅のリサイズ（ドッキング・フローティング表示中に右端をドラッグ）
    if (handleEl) {
      let resizeStartX = 0;
      let resizeStartWidth = 0;
      let resizeMoved = false;
      const canResizeNow = () => {
        if (window.innerWidth <= 1024) return false;
        return mode === 'docked' || (mode === 'floating' && (pinned || floatingOpen));
      };
      handleEl.addEventListener('mouseenter', () => {
        if (mode === 'floating' && !pinned) clearTimeout(closeTimer);
      });
      handleEl.addEventListener('mouseleave', () => {
        if (mode === 'floating' && !pinned && !isResizing) scheduleCloseFloating();
      });
      handleEl.addEventListener('mousedown', (e) => {
        if (!canResizeNow()) return;
        isResizing = true;
        resizeMoved = false;
        resizeStartX = e.clientX;
        resizeStartWidth = sidebarEl.offsetWidth;
        handleEl.classList.add('dragging');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        if (mode === 'floating') clearTimeout(closeTimer);
        e.preventDefault();
      });
      document.addEventListener('mousemove', (e) => {
        if (!isResizing) return;
        const deltaX = e.clientX - resizeStartX;
        if (Math.abs(deltaX) > 0) resizeMoved = true;
        if (resizeMoved) {
          widthMode = 'manual';
          width = Math.round(clampWidth(resizeStartWidth + deltaX));
          applyLayout();
        }
        e.preventDefault();
      });
      document.addEventListener('mouseup', () => {
        if (!isResizing) return;
        isResizing = false;
        handleEl.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        if (resizeMoved) {
          writeStorage('markdown-sidebar-width-mode', 'manual');
          writeStorage('markdown-sidebar-width', String(width));
        }
      });
      handleEl.addEventListener('dblclick', (e) => {
        if (!canResizeNow()) return;
        e.preventDefault();
        widthMode = 'auto';
        writeStorage('markdown-sidebar-width-mode', 'auto');
        writeStorage('markdown-sidebar-width', String(getClampedWidth()));
        applyLayout();
      });
    }

    window.addEventListener('resize', applyLayout);
    applyLayout();
  })();

  // エクスポート機能（右键菜单调用）
  let isExporting = false;
  const runExportToHtml = async function() {
    if (isExporting) return;
    isExporting = true;
    try {
      // ローカル画像をBase64に変換
      const imageMap = await convertImagesToBase64();

      // エクスポート用HTMLを生成
      const exportHTML = await generateExportHTML(isKatexEnabled, imageMap);

      // ファイル名を生成
      const fileName = decodedPath.split('/').pop().replace(/\.(md|markdown|mkdn)$/i, '') + '.html';

      // Blobを作成
      const blob = new Blob([exportHTML], { type: 'text/html;charset=utf-8' });

      // ダウンロードリンクを作成
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.style.display = 'none';

      // DOMに追加してクリック
      document.body.appendChild(a);
      a.click();

      // クリーンアップ
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 100);
    } catch (error) {
      alert(chrome.i18n.getMessage('exportFailed') + error.message);
    } finally {
      isExporting = false;
    }
  };

  // KaTeX切り替え機能（右键菜单调用）
  const toggleKatexRendering = function() {
    const newEnabled = !isKatexEnabled;
    localStorage.setItem('markdown-katex-enabled', newEnabled ? 'true' : 'false');
    location.reload();
  };

  // ===== 自定义右键菜单（屏蔽原生菜单，统一样式） =====
  (function initCustomContextMenu() {
    const menuMsg = (key, fallback) => {
      try {
        const value = chrome.i18n.getMessage(key);
        return value || fallback;
      } catch (error) {
        return fallback;
      }
    };
    const menuLabels = {
      copy: menuMsg('ctxCopy', '复制'),
      selectAll: menuMsg('ctxSelectAll', '全选'),
      showToc: menuMsg('ctxShowToc', '显示目录'),
      tocDocked: menuMsg('ctxTocDocked', '停靠侧栏'),
      tocFloatingPinned: menuMsg('ctxTocFloatingPinned', '悬浮固定'),
      tocFloatingHover: menuMsg('ctxTocFloatingHover', '悬浮跟随'),
      tocCollapsed: menuMsg('ctxTocCollapsed', '收起目录'),
      print: menuMsg('ctxPrint', '打印'),
      exportHtml: menuMsg('ctxExportHtml', '导出为 HTML'),
      katex: menuMsg('ctxKatex', 'TeX 数学公式'),
      edit: menuMsg('ctxEdit', '编辑文档'),
      viewSource: menuMsg('ctxViewSource', '查看源码'),
      richView: menuMsg('ctxRichView', '所见即所得'),
      exitEdit: menuMsg('ctxExitEdit', '退出编辑'),
      themeToDark: menuMsg('ctxThemeToDark', '切换深色模式'),
      themeToLight: menuMsg('ctxThemeToLight', '切换浅色模式')
    };
    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;

    const createItem = (options) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ctx-item' + (options.className ? ' ' + options.className : '');
      btn.setAttribute('role', options.role || 'menuitem');
      if (options.action) btn.dataset.action = options.action;
      if (options.icon) {
        const icon = document.createElement('span');
        icon.className = (options.check ? 'ctx-check' : 'ctx-icon');
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = options.icon;
        btn.appendChild(icon);
      }
      const label = document.createElement('span');
      label.className = 'ctx-label';
      label.textContent = options.label;
      btn.appendChild(label);
      if (options.arrow) {
        const arrow = document.createElement('span');
        arrow.className = 'ctx-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = '▸';
        btn.appendChild(arrow);
      }
      return btn;
    };
    const createSeparator = () => {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      sep.setAttribute('role', 'separator');
      return sep;
    };

    const copyItem = createItem({ action: 'copy', label: menuLabels.copy, icon: '❐' });
    const selectAllItem = createItem({ action: 'selectAll', label: menuLabels.selectAll, icon: '▣' });
    const editToggleItem = createItem({ action: 'editToggle', label: menuLabels.edit, icon: '✎' });
    const exitEditItem = createItem({ action: 'exitEdit', label: menuLabels.exitEdit, icon: '⎋' });
    const exportItem = createItem({ action: 'export', label: menuLabels.exportHtml, icon: '⬇' });
    const printItem = createItem({ action: 'print', label: menuLabels.print, icon: '⎙' });
    const katexItem = createItem({ action: 'katex', className: 'ctx-toggle-item', role: 'menuitemcheckbox', label: menuLabels.katex, icon: '✓', check: true });
    katexItem.setAttribute('aria-checked', isKatexEnabled ? 'true' : 'false');
    const themeItem = createItem({ action: 'theme', label: menuLabels.themeToDark, icon: '◐' });

    const group = document.createElement('div');
    group.className = 'ctx-group';
    const tocParent = createItem({ label: menuLabels.showToc, icon: '☰', arrow: true });
    tocParent.setAttribute('aria-haspopup', 'true');
    tocParent.setAttribute('aria-expanded', 'false');
    const submenu = document.createElement('div');
    submenu.className = 'ctx-submenu';
    submenu.setAttribute('role', 'menu');

    const tocOptions = [
      { key: 'docked', mode: 'docked', pinned: true, label: menuLabels.tocDocked },
      { key: 'floating-pinned', mode: 'floating', pinned: true, label: menuLabels.tocFloatingPinned },
      { key: 'floating-hover', mode: 'floating', pinned: false, label: menuLabels.tocFloatingHover },
      { key: 'collapsed', mode: 'collapsed', pinned: true, label: menuLabels.tocCollapsed }
    ];
    tocOptions.forEach((opt) => {
      const item = createItem({ className: 'ctx-check-item', role: 'menuitemradio', label: opt.label, icon: '✓', check: true });
      item.dataset.tocMode = opt.mode;
      item.dataset.tocPinned = opt.pinned ? 'true' : 'false';
      item.dataset.tocKey = opt.key;
      item.setAttribute('aria-checked', 'false');
      submenu.appendChild(item);
    });

    group.appendChild(tocParent);
    group.appendChild(submenu);
    const sepBeforeGroup = createSeparator();
    const sepAfterGroup = createSeparator();
    menu.appendChild(copyItem);
    menu.appendChild(selectAllItem);
    menu.appendChild(createSeparator());
    menu.appendChild(editToggleItem);
    menu.appendChild(exitEditItem);
    menu.appendChild(sepBeforeGroup);
    menu.appendChild(group);
    menu.appendChild(sepAfterGroup);
    menu.appendChild(exportItem);
    menu.appendChild(printItem);
    menu.appendChild(katexItem);
    menu.appendChild(themeItem);
    document.body.appendChild(menu);

    const getCurrentTocKey = () => {
      const api = window.__localMarkdownViewerToc;
      const state = api && api.getState ? api.getState() : { mode: 'docked', pinned: true };
      if (state.mode === 'collapsed') return 'collapsed';
      if (state.mode === 'floating') return state.pinned ? 'floating-pinned' : 'floating-hover';
      return 'docked';
    };
    const refreshTocChecks = () => {
      const current = getCurrentTocKey();
      submenu.querySelectorAll('.ctx-check-item').forEach((item) => {
        const active = item.dataset.tocKey === current;
        item.classList.toggle('active', active);
        item.setAttribute('aria-checked', active ? 'true' : 'false');
      });
    };
    const updateDynamicItems = () => {
      const sel = window.getSelection();
      const hasSelection = !!(sel && sel.toString().length > 0);
      copyItem.classList.toggle('disabled', !hasSelection);
      copyItem.setAttribute('aria-disabled', hasSelection ? 'false' : 'true');
      const themeLabel = themeItem.querySelector('.ctx-label');
      if (themeLabel) {
        themeLabel.textContent = document.body.getAttribute('data-theme') === 'dark'
          ? menuLabels.themeToLight : menuLabels.themeToDark;
      }
      const katexActive = isKatexEnabled;
      katexItem.classList.toggle('active', katexActive);
      katexItem.setAttribute('aria-checked', katexActive ? 'true' : 'false');
      // 編集状態に応じてメニュー項目を切り替える
      const editorApi = window.__localMarkdownViewerEditor;
      const edMode = editorApi && editorApi.isEditing && editorApi.isEditing() ? editorApi.getMode() : 'preview';
      const editLabel = editToggleItem.querySelector('.ctx-label');
      if (editLabel) {
        editLabel.textContent = edMode === 'preview'
          ? menuLabels.edit
          : (edMode === 'rich' ? menuLabels.viewSource : menuLabels.richView);
      }
      exitEditItem.style.display = edMode === 'preview' ? 'none' : '';
      const previewOnly = edMode === 'preview';
      sepAfterGroup.style.display = previewOnly ? '' : 'none';
      [group, exportItem, printItem, katexItem].forEach((el) => {
        el.style.display = previewOnly ? '' : 'none';
      });
      refreshTocChecks();
    };

    const SUBMENU_CLOSE_DELAY = 350;
    let submenuCloseTimer = null;
    const cancelSubmenuClose = () => {
      if (submenuCloseTimer) {
        clearTimeout(submenuCloseTimer);
        submenuCloseTimer = null;
      }
    };
    const openGroup = () => {
      cancelSubmenuClose();
      group.classList.add('open');
      tocParent.setAttribute('aria-expanded', 'true');
      submenu.classList.remove('flip');
      submenu.style.top = '-6px';
      const menuRect = menu.getBoundingClientRect();
      const subWidth = submenu.offsetWidth;
      if (window.innerWidth - menuRect.right < subWidth + 16) {
        submenu.classList.add('flip');
      }
      const subRect = submenu.getBoundingClientRect();
      let shift = 0;
      if (subRect.bottom > window.innerHeight - 8) shift = window.innerHeight - 8 - subRect.bottom;
      if (subRect.top + shift < 8) shift = 8 - subRect.top;
      if (shift) submenu.style.top = (parseFloat(submenu.style.top) + shift) + 'px';
    };
    const closeGroup = () => {
      cancelSubmenuClose();
      group.classList.remove('open');
      tocParent.setAttribute('aria-expanded', 'false');
      submenu.classList.remove('flip');
      submenu.style.top = '';
    };
    const scheduleCloseGroup = () => {
      cancelSubmenuClose();
      submenuCloseTimer = setTimeout(() => {
        submenuCloseTimer = null;
        closeGroup();
      }, SUBMENU_CLOSE_DELAY);
    };
    group.addEventListener('mouseenter', openGroup);
    group.addEventListener('mouseleave', scheduleCloseGroup);
    submenu.addEventListener('mouseenter', cancelSubmenuClose);
    submenu.addEventListener('mouseleave', scheduleCloseGroup);
    tocParent.addEventListener('click', (e) => {
      e.stopPropagation();
      if (group.classList.contains('open')) closeGroup(); else openGroup();
    });

    const fallbackCopy = (text) => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (error) { /* 無視 */ }
      document.body.removeChild(ta);
    };
    const copyText = (text) => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
      } else {
        fallbackCopy(text);
      }
    };
    const toggleTheme = () => {
      const current = document.body.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      document.body.setAttribute('data-theme', next);
      const themeBtn = document.querySelector('.theme-toggle');
      if (themeBtn) themeBtn.textContent = next === 'dark' ? '🌙' : '☀️';
      try { localStorage.setItem('markdown-theme', next); } catch (error) { /* 無視 */ }
    };

    const closeMenu = () => {
      if (menu.hidden) return;
      menu.hidden = true;
      closeGroup();
    };
    const positionMenu = (x, y) => {
      menu.style.left = '0px';
      menu.style.top = '0px';
      const rect = menu.getBoundingClientRect();
      const margin = 8;
      const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
      const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';
    };

    menu.addEventListener('click', (e) => {
      const tocItem = e.target.closest('.ctx-check-item');
      if (tocItem) {
        const api = window.__localMarkdownViewerToc;
        if (api && api.applyState) {
          api.applyState(tocItem.dataset.tocMode, tocItem.dataset.tocPinned === 'true');
        }
        refreshTocChecks();
        closeMenu();
        return;
      }
      const item = e.target.closest('.ctx-item');
      if (!item || item.classList.contains('disabled')) return;
      const action = item.dataset.action;
      if (action === 'copy') {
        const sel = window.getSelection();
        const text = sel ? sel.toString() : '';
        if (text) copyText(text);
        closeMenu();
      } else if (action === 'selectAll') {
        const target = document.querySelector('.markdown-body') || document.body;
        const range = document.createRange();
        range.selectNodeContents(target);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        closeMenu();
      } else if (action === 'print') {
        closeMenu();
        window.print();
      } else if (action === 'export') {
        closeMenu();
        runExportToHtml();
      } else if (action === 'editToggle') {
        closeMenu();
        const editorApi = window.__localMarkdownViewerEditor;
        if (!editorApi) return;
        if (!editorApi.isEditing()) editorApi.enter('rich');
        else editorApi.toggleSource();
      } else if (action === 'exitEdit') {
        closeMenu();
        const editorApi = window.__localMarkdownViewerEditor;
        if (editorApi) editorApi.exit();
      } else if (action === 'katex') {
        closeMenu();
        toggleKatexRendering();
      } else if (action === 'theme') {
        toggleTheme();
        closeMenu();
      }
    });

    document.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeGroup();
      updateDynamicItems();
      menu.hidden = false;
      let x = e.clientX;
      let y = e.clientY;
      if (!x && !y) {
        const targetEl = e.target && e.target.getBoundingClientRect ? e.target : null;
        const targetRect = targetEl ? targetEl.getBoundingClientRect() : null;
        x = targetRect ? targetRect.left + 8 : 20;
        y = targetRect ? targetRect.bottom + 4 : 20;
      }
      positionMenu(x, y);
    }, true);
    document.addEventListener('mousedown', (e) => {
      if (!menu.hidden && !menu.contains(e.target)) closeMenu();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.hidden) {
        e.preventDefault();
        closeMenu();
      }
    });
    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('scroll', closeMenu, true);
  })();

  // ===== Markdown 编辑模式（记事本式富文本编辑 + 源码视图 + 写回原文件） =====
  (function initMarkdownEditor() {
    const editorMsg = (key, fallback) => {
      try {
        const value = chrome.i18n.getMessage(key);
        return value || fallback;
      } catch (error) {
        return fallback;
      }
    };
    const EDITOR_LABELS = {
      save: editorMsg('editorSave', '保存'),
      exit: editorMsg('editorExit', '退出编辑'),
      saved: editorMsg('editorSaved', '已保存'),
      dirty: editorMsg('editorDirty', '未保存'),
      saving: editorMsg('editorSaving', '保存中…'),
      unauthorized: editorMsg('editorUnauthorized', '未授权保存（点击保存授权原文件）'),
      saveFailed: editorMsg('editorSaveFailed', '保存失败'),
      authorizing: editorMsg('editorAuthorizing', '等待授权…'),
      authorizingHint: editorMsg('editorAuthorizingHint', '请在浏览器弹窗中点击“修改文件”'),
      saveTimeout: editorMsg('editorSaveTimeout', '保存超时：请在浏览器弹窗中点击“修改文件”后重试'),
      verifyFailed: editorMsg('editorVerifyFailed', '写入校验失败：文件内容未更新，请重试'),
      permissionDenied: editorMsg('editorPermissionDenied', '未获得写入授权，请在弹窗中点击“修改文件”后重试'),
      mismatch: editorMsg('editorPickMismatch', '所选文件与当前文档不一致，请选择当前文件'),
      conflict: editorMsg('editorConflict', '文件已被其他程序修改，仍要覆盖保存吗？'),
      overwrite: editorMsg('editorOverwrite', '覆盖保存'),
      unsavedExit: editorMsg('editorUnsavedExit', '有未保存的修改，仍要退出编辑吗？'),
      keepEditing: editorMsg('editorKeepEditing', '继续编辑'),
      discardExit: editorMsg('editorDiscardExit', '放弃修改并退出'),
      ok: editorMsg('editorOk', '确定'),
      cancel: editorMsg('editorCancel', '取消'),
      linkPrompt: editorMsg('editorLinkPrompt', '链接地址'),
      linkTitle: editorMsg('editorLinkTitle', '链接'),
      linkTextLabel: editorMsg('editorLinkTextLabel', '显示文本消息'),
      linkTextPlaceholder: editorMsg('editorLinkTextPlaceholder', '链接文本(可选)'),
      linkAddressLabel: editorMsg('editorLinkAddressLabel', '地址'),
      linkAddressPlaceholder: editorMsg('editorLinkAddressPlaceholder', '链接到现有网页'),
      linkInsert: editorMsg('editorLinkInsert', '插入'),
      tableHeader: editorMsg('editorTableHeader', '表头'),
      tableCell: editorMsg('editorTableCell', '内容'),
      fileMenu: editorMsg('editorMenuFile', '文件'),
      editMenu: editorMsg('editorMenuEdit', '编辑'),
      viewMenu: editorMsg('editorMenuView', '查看'),
      selectAll: editorMsg('editorMenuSelectAll', '全选'),
      viewRich: editorMsg('ctxRichView', '所见即所得'),
      viewSource: editorMsg('ctxViewSource', '查看源码'),
      paragraphStyle: editorMsg('editorParagraphStyle', '段落样式'),
      clearFormat: editorMsg('editorClearFormat', '清除格式'),
      listBullet: editorMsg('editorListBullet', '项目符号列表'),
      listNumbered: editorMsg('editorListNumbered', '编号列表'),
      indentIncrease: editorMsg('editorIndentIncrease', '增加缩进量'),
      indentDecrease: editorMsg('editorIndentDecrease', '减少缩进量'),
      tableInsert: editorMsg('editorTableInsert', '插入表'),
      tableEdit: editorMsg('editorTableEdit', '编辑表'),
      rowAbove: editorMsg('editorRowAbove', '在上方插入行'),
      rowBelow: editorMsg('editorRowBelow', '在下方插入行'),
      colLeft: editorMsg('editorColLeft', '在左侧插入列'),
      colRight: editorMsg('editorColRight', '在右侧插入列'),
      delRow: editorMsg('editorDeleteRow', '删除行'),
      delCol: editorMsg('editorDeleteColumn', '删除列'),
      delTable: editorMsg('editorDeleteTable', '删除表格'),
      styleNames: {
        0: editorMsg('editorStyleBody', '正文'),
        1: editorMsg('editorStyle1', '标题'),
        2: editorMsg('editorStyle2', '副标题'),
        3: editorMsg('editorStyle3', '标题'),
        4: editorMsg('editorStyle4', '副标题'),
        5: editorMsg('editorStyle5', '节'),
        6: editorMsg('editorStyle6', '小节')
      }
    };
    const TABLE_GRID_COLS = 5;
    const TABLE_GRID_ROWS = 6;
    const ICON = {
      chevron: '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.6 3.3 5 6.7l3.4-3.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      arrow: '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.3 1.6 6.7 5 3.3 8.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      check: '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.2 7.4 5.4 10.6 11.8 3.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      list: '<svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="3.2" cy="4.6" r="1.05" fill="currentColor" stroke="none"/><circle cx="3.2" cy="9" r="1.05" fill="currentColor" stroke="none"/><circle cx="3.2" cy="13.4" r="1.05" fill="currentColor" stroke="none"/><path d="M6.8 4.6h8M6.8 9h8M6.8 13.4h8"/></svg>',
      link: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07l-1.42 1.42"/><path d="M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 0 0 7.07 7.07l1.42-1.42"/></svg>',
      table: '<svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="14" height="12" rx="1.6"/><path d="M2 7.2h14M2 11h14M7 3v12M11.5 3v12"/></svg>',
      clear: '<svg width="20" height="18" viewBox="0 0 20 18" fill="none" aria-hidden="true"><text x="0.5" y="13" font-size="12" font-weight="600" fill="currentColor" font-family="Segoe UI, Microsoft YaHei UI, sans-serif">Ab</text><path d="M12.8 15.4 15.7 12.5l2.3 2.3-2.6 2.6h-2.3z" fill="currentColor"/></svg>',
      tab: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="2.2" y="1.6" width="11.6" height="12.8" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5 5.3h6M5 8h6M5 10.7h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
      close: '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>'
    };

    const currentFileName = decodedPath.split('/').pop();
    const BLOCK_TAGS = ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'SECTION', 'ARTICLE', 'FIGURE', 'FIGCAPTION', 'DL', 'DT', 'DD'];
    const BLOCKISH = ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'SECTION', 'ARTICLE', 'FIGURE', 'FIGCAPTION', 'DL', 'DT', 'DD'];
    const EDITOR_SANITIZE_OPTS = {
      ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'ul', 'ol', 'li',
                     'blockquote', 'code', 'pre', 'strong', 'em', 'b', 'i', 'img',
                     'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'div', 'span',
                     'br', 'hr', 'del', 's', 'ins', 'input',
                     'details', 'summary', 'kbd', 'mark', 'sub', 'sup',
                     'abbr', 'cite', 'q', 'time', 'dl', 'dt', 'dd', 'u', 'center'],
      ALLOWED_ATTR: ['href', 'src', 'alt', 'class', 'id', 'align', 'width', 'height',
                     'title', 'type', 'checked', 'disabled', 'start', 'value',
                     'colspan', 'rowspan', 'border', 'cellpadding', 'cellspacing',
                     'dir', 'lang', 'name', 'cite', 'abbr', 'open', 'datetime'],
      ALLOW_DATA_ATTR: false,
      ALLOW_UNKNOWN_PROTOCOLS: false,
      ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|data|file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i
    };

    let cleanMarked = null;
    try {
      if (marked && typeof marked.Marked === 'function') {
        cleanMarked = new marked.Marked({ gfm: true, breaks: true });
      }
    } catch (error) {
      cleanMarked = null;
    }

    let overlay = null;
    let toolbarEl = null;
    let richEl = null;
    let sourceEl = null;
    let statusEl = null;
    let scrollEl = null;
    let editing = false;
    let viewMode = 'rich';
    let dirty = false;
    let lastSavedMd = '';
    let baselineMtime = 0;
    let fileHandle = null;
    let handleGranted = false;
    let saveTimer = null;
    let saving = false;
    let queuedSave = false;
    let queuedGesture = false;
    let savePromise = null;
    let savedOnce = false;
    let modalEl = null;
    let tabEl = null;
    let openMenus = [];
    let openMenuKey = null;
    let openMenuTrigger = null;
    let submenuEl = null;
    let tableSel = { rows: 1, cols: 1 };
    let menuScrollTop = 0;
    let menuWinW = 0;
    let menuWinH = 0;

    // ---- モーダルダイアログ ----
    const showModal = (options) => new Promise((resolve) => {
      if (modalEl) {
        modalEl.remove();
        modalEl = null;
      }
      const backdrop = document.createElement('div');
      backdrop.className = 'editor-modal-backdrop';
      const dialog = document.createElement('div');
      dialog.className = 'editor-modal';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      const msg = document.createElement('p');
      msg.className = 'editor-modal-msg';
      msg.textContent = options.message || '';
      dialog.appendChild(msg);
      let inputEl = null;
      if (options.input) {
        inputEl = document.createElement('input');
        inputEl.type = 'text';
        inputEl.className = 'editor-modal-input';
        inputEl.value = options.inputValue || '';
        inputEl.placeholder = options.placeholder || '';
        dialog.appendChild(inputEl);
      }
      const actions = document.createElement('div');
      actions.className = 'editor-modal-actions';
      const finish = (value) => {
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        if (modalEl === backdrop) modalEl = null;
        resolve(value);
      };
      const buttons = options.buttons || [{ value: 'ok', label: EDITOR_LABELS.ok, primary: true }];
      buttons.forEach((item) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'editor-btn' + (item.primary ? ' primary' : '');
        btn.textContent = item.label;
        btn.addEventListener('click', () => {
          if (inputEl && item.value === 'ok') finish(inputEl.value.trim());
          else finish(item.value);
        });
        actions.appendChild(btn);
      });
      dialog.appendChild(actions);
      backdrop.appendChild(dialog);
      document.body.appendChild(backdrop);
      modalEl = backdrop;
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          finish(options.cancelValue !== undefined ? options.cancelValue : null);
        } else if (e.key === 'Enter' && inputEl) {
          e.stopPropagation();
          e.preventDefault();
          finish(inputEl.value.trim());
        }
      };
      document.addEventListener('keydown', onKey, true);
      setTimeout(() => {
        if (inputEl) {
          inputEl.focus();
          inputEl.select();
        } else {
          const primary = dialog.querySelector('.editor-btn.primary') || dialog.querySelector('.editor-btn');
          if (primary) primary.focus();
        }
      }, 0);
    });

    // ---- 链接对话框（Windows 11 记事本样式：显示文本消息 / 地址） ----
    const showLinkDialog = (options) => new Promise((resolve) => {
      const opts = options || {};
      if (modalEl) {
        modalEl.remove();
        modalEl = null;
      }
      const backdrop = document.createElement('div');
      backdrop.className = 'editor-modal-backdrop';
      const dialog = document.createElement('div');
      dialog.className = 'editor-modal np-link-modal';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-label', EDITOR_LABELS.linkTitle);

      const body = document.createElement('div');
      body.className = 'np-link-body';
      const title = document.createElement('h2');
      title.className = 'np-link-title';
      title.textContent = EDITOR_LABELS.linkTitle;
      body.appendChild(title);

      const makeField = (labelText, placeholder, value) => {
        const field = document.createElement('label');
        field.className = 'np-field';
        const label = document.createElement('span');
        label.className = 'np-field-label';
        label.textContent = labelText;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'np-field-input';
        input.placeholder = placeholder;
        input.value = value || '';
        input.autocomplete = 'off';
        input.spellcheck = false;
        field.appendChild(label);
        field.appendChild(input);
        return { field: field, input: input };
      };
      const textField = makeField(EDITOR_LABELS.linkTextLabel, EDITOR_LABELS.linkTextPlaceholder, opts.text);
      const urlField = makeField(EDITOR_LABELS.linkAddressLabel, EDITOR_LABELS.linkAddressPlaceholder, opts.url);
      body.appendChild(textField.field);
      body.appendChild(urlField.field);

      const actions = document.createElement('div');
      actions.className = 'np-link-actions';
      const insertBtn = document.createElement('button');
      insertBtn.type = 'button';
      insertBtn.className = 'np-link-btn primary';
      insertBtn.textContent = EDITOR_LABELS.linkInsert;
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'np-link-btn';
      cancelBtn.textContent = EDITOR_LABELS.cancel;
      actions.appendChild(insertBtn);
      actions.appendChild(cancelBtn);

      let closed = false;
      const finish = (value) => {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        if (modalEl === backdrop) modalEl = null;
        resolve(value);
      };
      const syncInsert = () => {
        insertBtn.disabled = urlField.input.value.trim() === '';
      };
      const submit = () => {
        const url = urlField.input.value.trim();
        if (!url) {
          urlField.input.focus();
          return;
        }
        finish({ text: textField.input.value.trim(), url: url });
      };
      urlField.input.addEventListener('input', syncInsert);
      insertBtn.addEventListener('click', submit);
      cancelBtn.addEventListener('click', () => finish(null));
      backdrop.addEventListener('mousedown', (e) => {
        if (e.target === backdrop) finish(null);
      });
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          finish(null);
        } else if (e.key === 'Enter') {
          e.stopPropagation();
          e.preventDefault();
          submit();
        }
      };
      document.addEventListener('keydown', onKey, true);
      syncInsert();
      dialog.appendChild(body);
      dialog.appendChild(actions);
      backdrop.appendChild(dialog);
      document.body.appendChild(backdrop);
      modalEl = backdrop;
      setTimeout(() => {
        textField.input.focus();
        textField.input.select();
      }, 0);
    });

    // ---- IndexedDB に保存したファイルハンドル（次回以降の再選択を省略） ----
    const openEditorDb = () => new Promise((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') {
          resolve(null);
          return;
        }
        const req = indexedDB.open('local-markdown-viewer-editor', 1);
        req.onupgradeneeded = () => {
          try { req.result.createObjectStore('handles'); } catch (error) { /* 無視 */ }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch (error) {
        resolve(null);
      }
    });
    const loadHandleFromDb = async () => {
      const db = await openEditorDb();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction('handles', 'readonly');
          const rq = tx.objectStore('handles').get(location.pathname);
          rq.onsuccess = () => resolve(rq.result || null);
          rq.onerror = () => resolve(null);
        } catch (error) {
          resolve(null);
        }
      });
    };
    const saveHandleToDb = async (handle) => {
      const db = await openEditorDb();
      if (!db) return;
      try {
        const tx = db.transaction('handles', 'readwrite');
        tx.objectStore('handles').put(handle, location.pathname);
      } catch (error) { /* 無視 */ }
    };
    // 上書き前の内容をブラウザ側にスナップショットとして残す（最大3件）
    const pushSnapshot = (md) => {
      if (!md) return;
      try {
        const key = 'markdown-edit-snapshots:' + location.pathname;
        let list = [];
        try { list = JSON.parse(localStorage.getItem(key) || '[]'); } catch (error) { list = []; }
        if (!Array.isArray(list)) list = [];
        const lastItem = list[list.length - 1];
        if (lastItem && lastItem.md === md) return;
        list.push({ t: Date.now(), md: md });
        while (list.length > 3) list.shift();
        localStorage.setItem(key, JSON.stringify(list));
      } catch (error) { /* 容量超過などは無視 */ }
    };

    // ---- HTML → Markdown シリアライザ ----
    const escapeInlineText = (text) => {
      let out = text.replace(/\u00a0/g, ' ').replace(/<(?=[A-Za-z\/!?])/g, '&lt;');
      // 行頭でブロック記法として解釈されうる文字をエスケープ
      out = out.replace(/(^|\n)([ \t]*)(#{1,6}(?=\s)|>|[-+*](?=\s)|\d+(?=[.)]\s))/g, (m, nl, sp, tok) => {
        if (/^\d+$/.test(tok)) return nl + sp + tok + '\\';
        return nl + sp + '\\' + tok;
      });
      return out;
    };
    const serializeInlineNode = (node) => {
      if (!node) return '';
      if (node.nodeType === 3) return escapeInlineText(node.nodeValue || '');
      if (node.nodeType !== 1) return '';
      const tag = node.tagName;
      if (tag === 'BR') return '  \n';
      if (tag === 'STRONG' || tag === 'B') {
        const inner = serializeInlineNodes(node.childNodes);
        return inner.trim() ? '**' + inner + '**' : inner;
      }
      if (tag === 'EM' || tag === 'I') {
        const inner = serializeInlineNodes(node.childNodes);
        return inner.trim() ? '*' + inner + '*' : inner;
      }
      if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') {
        const inner = serializeInlineNodes(node.childNodes);
        return inner.trim() ? '~~' + inner + '~~' : inner;
      }
      if (tag === 'CODE') {
        if (node.closest && node.closest('pre')) return node.textContent || '';
        const t = node.textContent || '';
        if (!t) return '';
        if (t.indexOf('`') === -1) return '`' + t + '`';
        return '`` ' + t + ' ``';
      }
      if (tag === 'A') {
        const href = node.getAttribute('href') || '';
        const inner = serializeInlineNodes(node.childNodes).trim();
        if (!href) return inner;
        const title = node.getAttribute('title') || '';
        const text = inner || href;
        return '[' + text + '](' + href + (title ? ' "' + title.replace(/"/g, '\\"') + '"' : '') + ')';
      }
      if (tag === 'IMG') {
        const src = node.getAttribute('src') || '';
        const alt = node.getAttribute('alt') || '';
        const title = node.getAttribute('title');
        if (!src) return '';
        return '![' + alt + '](' + src + (title ? ' "' + title.replace(/"/g, '\\"') + '"' : '') + ')';
      }
      if (tag === 'INPUT') return '';
      if (tag === 'U' || tag === 'SUB' || tag === 'SUP' || tag === 'KBD' || tag === 'MARK' || tag === 'ABBR') {
        // Markdown に対応記法がないものは生HTMLとして保持
        return node.outerHTML;
      }
      return serializeInlineNodes(node.childNodes);
    };
    const serializeInlineNodes = (nodes) => {
      let out = '';
      for (let i = 0; i < nodes.length; i++) out += serializeInlineNode(nodes[i]);
      return out;
    };
    const containsBlockChild = (el) => {
      for (let i = 0; i < el.childNodes.length; i++) {
        const n = el.childNodes[i];
        if (n.nodeType === 1 && BLOCK_TAGS.indexOf(n.tagName) !== -1) return true;
      }
      return false;
    };
    const serializeMixed = (nodes) => {
      const blocks = [];
      let inlineBuf = '';
      const flush = () => {
        const text = inlineBuf.replace(/^\s+|\s+$/g, '');
        if (text) blocks.push(text);
        inlineBuf = '';
      };
      Array.prototype.forEach.call(nodes, (node) => {
        if (node.nodeType === 1 && BLOCK_TAGS.indexOf(node.tagName) !== -1) {
          flush();
          const md = serializeBlockNode(node);
          if (md) blocks.push(md);
        } else {
          inlineBuf += serializeInlineNode(node);
        }
      });
      flush();
      return blocks.join('\n\n');
    };
    const serializePre = (el) => {
      const codeEl = el.querySelector('code');
      const target = codeEl || el;
      const cls = (codeEl && codeEl.getAttribute('class')) || el.getAttribute('class') || '';
      const langMatch = cls.match(/language-([A-Za-z0-9_+-]+)/);
      const lang = langMatch ? langMatch[1] : '';
      let code = (target.textContent || '').replace(/\r\n/g, '\n').replace(/\n$/, '');
      const fence = code.indexOf('```') !== -1 ? '~~~~' : '```';
      return fence + lang + '\n' + code + '\n' + fence;
    };
    const serializeList = (el) => {
      const ordered = el.tagName === 'OL';
      const lines = [];
      let index = 1;
      if (ordered) {
        const startAttr = parseInt(el.getAttribute('start') || '', 10);
        if (!isNaN(startAttr)) index = startAttr;
      }
      Array.prototype.forEach.call(el.children, (li) => {
        if (li.tagName !== 'LI') return;
        const nested = [];
        const contentNodes = [];
        Array.prototype.forEach.call(li.childNodes, (ch) => {
          if (ch.nodeType === 1 && (ch.tagName === 'UL' || ch.tagName === 'OL')) nested.push(ch);
          else contentNodes.push(ch);
        });
        let checkbox = null;
        contentNodes.forEach((n) => {
          if (!checkbox && n.nodeType === 1 && n.tagName === 'INPUT' && (n.getAttribute('type') || '').toLowerCase() === 'checkbox') checkbox = n;
        });
        let marker = ordered ? (index++) + '. ' : '- ';
        if (checkbox) marker += (checkbox.checked || checkbox.hasAttribute('checked')) ? '[x] ' : '[ ] ';
        const md = serializeMixed(contentNodes).trim();
        const mdLines = md ? md.split('\n') : [''];
        const first = mdLines.shift() || '';
        lines.push(marker + first);
        const pad = ordered ? ' '.repeat(String(Math.max(1, index - 1)).length + 2) : '  ';
        mdLines.forEach((line) => lines.push(line ? pad + line : ''));
        nested.forEach((nl) => {
          const sub = serializeBlockNode(nl);
          sub.split('\n').forEach((line) => lines.push(line ? '    ' + line : ''));
        });
      });
      return lines.join('\n');
    };
    const serializeTable = (el) => {
      const rows = [];
      let hasComplex = false;
      Array.prototype.forEach.call(el.querySelectorAll('tr'), (tr) => {
        const cells = [];
        Array.prototype.forEach.call(tr.children, (cell) => {
          if (cell.tagName !== 'TH' && cell.tagName !== 'TD') return;
          if ((cell.colSpan && cell.colSpan > 1) || (cell.rowSpan && cell.rowSpan > 1)) hasComplex = true;
          const text = serializeInlineNodes(cell.childNodes).replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|').trim();
          cells.push(text);
        });
        if (cells.length) rows.push(cells);
      });
      if (!rows.length) return '';
      if (hasComplex) return el.outerHTML;
      const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
      const padRow = (r) => {
        const copy = r.slice();
        while (copy.length < colCount) copy.push('');
        return '| ' + copy.join(' | ') + ' |';
      };
      const sep = '| ' + new Array(colCount + 1).join('--- |');
      const out = [padRow(rows[0]), sep.replace(/\|$/, '|')];
      for (let i = 1; i < rows.length; i++) out.push(padRow(rows[i]));
      return out.join('\n');
    };
    const serializeBlockNode = (el) => {
      const tag = el.tagName;
      if (tag === 'HR') return '---';
      if (/^H[1-6]$/.test(tag)) {
        const level = parseInt(tag.charAt(1), 10);
        const text = serializeInlineNodes(el.childNodes).replace(/\s+/g, ' ').trim();
        return text ? '#'.repeat(level) + ' ' + text : '';
      }
      if (tag === 'PRE') return serializePre(el);
      if (tag === 'BLOCKQUOTE') {
        const inner = serializeMixed(el.childNodes);
        return inner.split('\n').map((line) => (line.length ? '> ' + line : '>')).join('\n');
      }
      if (tag === 'UL' || tag === 'OL') return serializeList(el);
      if (tag === 'TABLE') return serializeTable(el);
      if (containsBlockChild(el)) return serializeMixed(el.childNodes);
      return serializeInlineNodes(el.childNodes).replace(/^\s+|\s+$/g, '');
    };
    const isBlankEditableBlock = (node) => {
      if (!node || node.nodeType !== 1) return false;
      if (node.tagName !== 'P' && node.tagName !== 'DIV') return false;
      if (node.querySelector && node.querySelector('img,table,pre,blockquote,ul,ol,hr')) return false;
      const text = (node.textContent || '').replace(/[\u200b\u00a0]/g, '');
      return !text.trim();
    };
    const serializeWrapper = (el) => {
      const units = [];
      let inlineBuf = '';
      const flushInline = () => {
        const text = inlineBuf.replace(/^\s+|\s+$/g, '');
        if (text) units.push({ type: 'text', md: text });
        inlineBuf = '';
      };
      Array.prototype.forEach.call(el.childNodes, (node) => {
        if (node.nodeType === 1 && BLOCK_TAGS.indexOf(node.tagName) !== -1) {
          flushInline();
          // 空の段落（Enter で作った空行）は編集上の意味を持つので保持する
          if (isBlankEditableBlock(node)) {
            units.push({ type: 'empty' });
            return;
          }
          const md = serializeBlockNode(node);
          if (md) units.push({ type: 'text', md });
          return;
        }
        inlineBuf += serializeInlineNode(node);
      });
      flushInline();
      let out = '';
      let hasContent = false;
      let pendingEmpty = 0;
      units.forEach((unit) => {
        if (unit.type === 'empty') {
          pendingEmpty++;
          return;
        }
        if (!hasContent) out += '\n'.repeat(pendingEmpty);
        else out += '\n\n' + '\n'.repeat(pendingEmpty);
        out += unit.md;
        hasContent = true;
        pendingEmpty = 0;
      });
      if (hasContent) out += '\n'.repeat(pendingEmpty);
      else if (pendingEmpty > 0) out += '\n'.repeat(pendingEmpty - 1);
      return out;
    };
    const serializeRich = () => {
      if (!richEl) return lastSavedMd || '';
      const parts = [richEl.dataset.front || '', richEl.dataset.lead || ''];
      Array.prototype.forEach.call(richEl.children, (block) => {
        if (!block.classList || !block.classList.contains('wys-block')) return;
        let md = block.dataset.md || '';
        if (block.dataset.dirty === '1') {
          md = serializeWrapper(block);
          block.dataset.md = md;
        }
        parts.push(md + (block.dataset.trail || ''));
      });
      return parts.join('');
    };
    const refreshDirtyBlocks = () => {
      if (!richEl) return;
      Array.prototype.forEach.call(richEl.children, (block) => {
        if (!block.classList || !block.classList.contains('wys-block')) return;
        if (block.classList.contains('wys-blank')) {
          const hasText = (block.textContent || '').replace(/[\u200b\u00a0]/g, '').trim().length > 0
            || block.querySelector('img,table,pre,blockquote,ul,ol,hr');
          if (hasText) block.classList.remove('wys-blank');
        }
        if (block.innerHTML !== block.dataset.snapHtml) {
          block.dataset.dirty = '1';
          block.dataset.md = serializeWrapper(block);
        }
      });
      // 空行块之前的块不再保留段间距
      Array.prototype.forEach.call(richEl.children, (block) => {
        if (!block.classList || !block.classList.contains('wys-block')) return;
        const next = block.nextElementSibling;
        block.classList.toggle('wys-tight', !!(next && next.classList && next.classList.contains('wys-blank')));
      });
    };
    const getMarkdown = () => {
      if (viewMode === 'source' && sourceEl) return sourceEl.value;
      refreshDirtyBlocks();
      return serializeRich();
    };

    // ---- Markdown → 编辑用クリーンHTML（装飾なし・サニタイズ済み） ----
    const sanitizeEditorHtml = (html) => {
      try {
        return DOMPurify.sanitize(html, EDITOR_SANITIZE_OPTS);
      } catch (error) {
        return escapeHtml(html);
      }
    };
    const splitFrontmatterRaw = (md) => {
      const info = extractFrontmatter(md);
      if (!info || typeof info.rest !== 'string') return { front: '', body: md };
      return { front: md.slice(0, md.length - info.rest.length), body: info.rest };
    };
    const buildRichContent = (md) => {
      if (!richEl) return;
      const parts = splitFrontmatterRaw(md || '');
      richEl.dataset.front = parts.front || '';
      richEl.dataset.lead = '';
      richEl.innerHTML = '';
      if (!cleanMarked) {
        // フォールバック（通常は到達しない）: 全文を1ブロックとして表示
        const wrap = document.createElement('div');
        wrap.className = 'wys-block';
        wrap.textContent = md || '';
        wrap.dataset.md = md || '';
        wrap.dataset.trail = '';
        wrap.dataset.snapHtml = wrap.innerHTML;
        richEl.appendChild(wrap);
        return;
      }
      let tokens = [];
      try {
        tokens = cleanMarked.lexer(parts.body || '');
      } catch (error) {
        tokens = [];
      }
      const newlineCount = (text) => ((text || '').match(/\n/g) || []).length;
      const makeBlankBlock = () => {
        const blank = document.createElement('div');
        blank.className = 'wys-block wys-blank';
        blank.innerHTML = '<p><br></p>';
        blank.dataset.md = '';
        blank.dataset.trail = '\n';
        blank.dataset.snapHtml = blank.innerHTML;
        return blank;
      };
      const appendBlankLines = (count) => {
        const total = Math.min(Math.max(count, 0), 200);
        for (let i = 0; i < total; i++) {
          const prev = richEl.lastElementChild;
          if (prev && prev.classList && prev.classList.contains('wys-block')) {
            prev.classList.add('wys-tight');
          }
          richEl.appendChild(makeBlankBlock());
        }
      };
      let hasBlock = false;
      tokens.forEach((tok) => {
        if (tok.type === 'space') {
          // 空行を実際の空ブロックとして挿入する（クリックでカーソルを置けるように）
          const n = newlineCount(tok.raw || '');
          const last = richEl.lastElementChild;
          if (!hasBlock || !last) {
            appendBlankLines(n);
          } else if (last.dataset && last.dataset.trail) {
            // 直前のブロックが既に行末改行を持っている → 残りはすべて空行
            appendBlankLines(n);
          } else {
            // 直前のブロックは行末改行を持たない → 1 つを行末改行に使い、残りが空行
            last.dataset.trail = '\n';
            appendBlankLines(Math.max(n - 1, 0));
          }
          return;
        }
        let html = '';
        try {
          html = cleanMarked.parser([tok]);
        } catch (error) {
          html = '<p>' + escapeHtml(tok.raw || '') + '</p>';
        }
        const wrap = document.createElement('div');
        wrap.className = 'wys-block';
        wrap.innerHTML = sanitizeEditorHtml(html);
        const raw = tok.raw || '';
        const trailMatch = raw.match(/\s*$/);
        const trail = trailMatch ? trailMatch[0] : '';
        const trailingNewlines = newlineCount(trail);
        wrap.dataset.md = raw.slice(0, raw.length - trail.length);
        wrap.dataset.trail = trailingNewlines > 0 ? '\n' : '';
        wrap.dataset.snapHtml = wrap.innerHTML;
        richEl.appendChild(wrap);
        hasBlock = true;
        if (trailingNewlines > 0) appendBlankLines(trailingNewlines - 1);
      });
      if (!richEl.querySelector('.wys-block')) {
        const empty = document.createElement('div');
        empty.className = 'wys-block';
        empty.innerHTML = '<p><br></p>';
        empty.dataset.md = '';
        empty.dataset.trail = '';
        empty.dataset.snapHtml = empty.innerHTML;
        richEl.appendChild(empty);
      }
    };

    // ---- ステータス表示・自動保存 ----
    const setStatus = (state, detail) => {
      if (tabEl) tabEl.dataset.dirty = state === 'saved' ? '0' : '1';
      if (!statusEl) return;
      statusEl.dataset.state = state;
      if (state === 'saved') statusEl.textContent = EDITOR_LABELS.saved;
      else if (state === 'dirty') statusEl.textContent = EDITOR_LABELS.dirty;
      else if (state === 'saving') statusEl.textContent = EDITOR_LABELS.saving;
      else if (state === 'authorizing') statusEl.textContent = detail || EDITOR_LABELS.authorizing;
      else if (state === 'unauthorized') statusEl.textContent = EDITOR_LABELS.unauthorized;
      else statusEl.textContent = detail || EDITOR_LABELS.saveFailed;
    };
    const scheduleAutoSave = () => {
      if (!handleGranted) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        if (editing && dirty && handleGranted) saveNow(false);
      }, 900);
    };
    const markDirty = () => {
      dirty = true;
      if (handleGranted) {
        setStatus('dirty');
        scheduleAutoSave();
      } else {
        setStatus('unauthorized');
      }
    };

    // ---- ファイルハンドルの取得（初回のみピッカー、以後は権限確認） ----
    const nameMatches = (handle) => handle && typeof handle.name === 'string' && handle.name.toLowerCase() === currentFileName.toLowerCase();
    // 改行コード・BOM・末尾改行の差を無視して文書内容を比較する
    const normalizeDocText = (text) => String(text == null ? '' : text)
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\n+$/, '');
    // 書き込み検証用：末尾の改行も含めて厳密に比較する（空行の保存も検証する）
    const normalizeDocTextExact = (text) => String(text == null ? '' : text)
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n');
    // 保存済みハンドルが「いま開いている文書」を指しているか確認する
    const handleMatchesSource = async (handle) => {
      try {
        const file = await handle.getFile();
        const text = await file.text();
        return normalizeDocText(text) === normalizeDocText(originalMarkdownSource);
      } catch (error) {
        return false;
      }
    };
    const withTimeout = (promise, ms, message) => new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const err = new Error(message);
        err.code = 'Timeout';
        reject(err);
      }, ms);
      Promise.resolve(promise).then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      }, (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
    });
    // 権限確認ダイアログの待ち時間に、押すべきボタンをステータスへ案内する
    const beginAuthorizeHint = () => {
      let finished = false;
      let shown = false;
      const timer = setTimeout(() => {
        if (finished) return;
        shown = true;
        setStatus('authorizing', EDITOR_LABELS.authorizingHint);
      }, 1200);
      return () => {
        finished = true;
        clearTimeout(timer);
        return shown;
      };
    };
    const ensureHandle = async (allowPrompt) => {
      const readMtime = async (handle) => {
        try {
          const file = await handle.getFile();
          baselineMtime = file.lastModified || 0;
        } catch (error) { /* 無視 */ }
      };
      if (fileHandle) {
        let perm = 'prompt';
        try { perm = await fileHandle.queryPermission({ mode: 'readwrite' }); } catch (error) { perm = 'granted'; }
        if (perm === 'granted') {
          handleGranted = true;
          if (!baselineMtime) await readMtime(fileHandle);
          return fileHandle;
        }
        if (allowPrompt) {
          const endHint = beginAuthorizeHint();
          try { perm = await fileHandle.requestPermission({ mode: 'readwrite' }); } catch (error) { perm = 'denied'; }
          if (endHint() && perm !== 'granted' && editing) setStatus(dirty ? 'dirty' : 'unauthorized');
          if (perm === 'granted') {
            handleGranted = true;
            await readMtime(fileHandle);
            return fileHandle;
          }
        }
        fileHandle = null;
        handleGranted = false;
      }
      const stored = await loadHandleFromDb();
      if (nameMatches(stored)) {
        try {
          let perm = await stored.queryPermission({ mode: 'readwrite' });
          if (perm !== 'granted' && allowPrompt) {
            const endHint = beginAuthorizeHint();
            try { perm = await stored.requestPermission({ mode: 'readwrite' }); } catch (error) { perm = 'denied'; }
            if (endHint() && perm !== 'granted' && editing) setStatus(dirty ? 'dirty' : 'unauthorized');
          }
          if (perm === 'granted') {
            // 保存済みハンドルが別ファイル／消えたファイルを指している場合は使わない
            if (await handleMatchesSource(stored)) {
              fileHandle = stored;
              handleGranted = true;
              await readMtime(stored);
              return stored;
            }
            saveHandleToDb(null);
          }
        } catch (error) { /* 無視 */ }
      }
      if (!allowPrompt) return null;
      if (typeof window.showOpenFilePicker !== 'function') {
        const err = new Error('File System Access API is not available');
        err.code = 'Unsupported';
        throw err;
      }
      let handles;
      try {
        handles = await window.showOpenFilePicker({
          multiple: false,
          excludeAcceptAllOption: false,
          types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown', '.mkdn'] } }]
        });
      } catch (error) {
        const err = new Error((error && error.message) || 'aborted');
        err.code = (error && error.name) || 'AbortError';
        throw err;
      }
      const picked = handles && handles[0];
      if (!picked) {
        const err = new Error('aborted');
        err.code = 'AbortError';
        throw err;
      }
      if (!nameMatches(picked)) {
        const err = new Error('mismatch');
        err.code = 'Mismatch';
        throw err;
      }
      fileHandle = picked;
      handleGranted = true;
      saveHandleToDb(picked);
      await readMtime(picked);
      return picked;
    };

    const saveNow = (userGesture) => {
      if (savePromise) {
        queuedSave = true;
        queuedGesture = queuedGesture || !!userGesture;
        return savePromise.then(() => !dirty);
      }
      const run = async () => {
        clearTimeout(saveTimer);
        saveTimer = null;
        if (!handleGranted) {
          let handle = null;
          try {
            handle = await ensureHandle(!!userGesture);
          } catch (error) {
            const code = error && error.code;
            if (code === 'Mismatch') setStatus('error', EDITOR_LABELS.mismatch);
            else if (code === 'AbortError' || code === 'Abort') {
              if (dirty) setStatus(handleGranted ? 'dirty' : 'unauthorized');
            } else setStatus('error', (error && error.message) || EDITOR_LABELS.saveFailed);
            return false;
          }
          if (!handle) {
            if (dirty) setStatus('unauthorized');
            return false;
          }
        }
        saving = true;
        setStatus('saving');
        let hintTimer = null;
        try {
          let md = getMarkdown();
          if (baselineMtime) {
            try {
              const disk = await fileHandle.getFile();
              if (disk.lastModified !== baselineMtime && md !== lastSavedMd) {
                const overwrite = await showModal({
                  message: EDITOR_LABELS.conflict,
                  buttons: [
                    { value: 'overwrite', label: EDITOR_LABELS.overwrite, primary: true },
                    { value: 'cancel', label: EDITOR_LABELS.cancel, cancelValue: null }
                  ]
                });
                if (overwrite !== 'overwrite') {
                  setStatus(handleGranted ? 'dirty' : 'unauthorized');
                  return false;
                }
                md = getMarkdown();
              }
            } catch (error) { /* 取得失敗は無視 */ }
          }
          // createWritable は Chrome の書き込み許可ダイアログの回答待ちで止まることがある。
          // 少し待っても終わらない場合は「どこを押せばよいか」をステータスに明示する。
          hintTimer = setTimeout(() => {
            if (saving) setStatus('authorizing', EDITOR_LABELS.authorizingHint);
          }, 1200);
          let writable;
          try {
            writable = await withTimeout(
              Promise.resolve().then(() => fileHandle.createWritable()),
              60000,
              EDITOR_LABELS.saveTimeout
            );
          } finally {
            clearTimeout(hintTimer);
            hintTimer = null;
          }
          await withTimeout(
            Promise.resolve().then(() => writable.write(md)),
            30000,
            EDITOR_LABELS.saveTimeout
          );
          await withTimeout(
            Promise.resolve().then(() => writable.close()),
            30000,
            EDITOR_LABELS.saveTimeout
          );
          // 書き込み後に必ず読み戻して内容を照合する（「保存済み」と表示したのに
          // ファイルが変わっていない、という状態を絶対に作らない）
          let verified = false;
          try {
            const after = await fileHandle.getFile();
            const backText = await after.text();
            verified = normalizeDocTextExact(backText) === normalizeDocTextExact(md);
          } catch (error) {
            verified = false;
          }
          if (!verified) {
            setStatus('error', EDITOR_LABELS.verifyFailed);
            return false;
          }
          pushSnapshot(lastSavedMd || originalMarkdownSource);
          lastSavedMd = md;
          dirty = false;
          savedOnce = true;
          try {
            const after = await fileHandle.getFile();
            baselineMtime = after.lastModified || 0;
          } catch (error) { /* 無視 */ }
          setStatus('saved');
          return true;
        } catch (error) {
          if (hintTimer) { clearTimeout(hintTimer); hintTimer = null; }
          const errName = error && error.name;
          const errCode = error && error.code;
          if (errCode === 'Timeout') {
            setStatus('error', error.message || EDITOR_LABELS.saveTimeout);
          } else if (errName === 'NotAllowedError' || errName === 'SecurityError') {
            handleGranted = false;
            fileHandle = null;
            setStatus('error', EDITOR_LABELS.permissionDenied);
          } else {
            setStatus('error', (error && error.message) || EDITOR_LABELS.saveFailed);
          }
          return false;
        } finally {
          if (hintTimer) { clearTimeout(hintTimer); hintTimer = null; }
          saving = false;
          if (queuedSave) {
            queuedSave = false;
            const gesture = queuedGesture;
            queuedGesture = false;
            setTimeout(() => {
              if (editing && (dirty || gesture)) saveNow(gesture || handleGranted);
            }, 0);
          }
        }
      };
      savePromise = run();
      savePromise.then(() => { savePromise = null; }, () => { savePromise = null; });
      return savePromise;
    };

    // ---- ツールバーコマンド ----
    const findCurrentWrapper = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return null;
      const node = sel.getRangeAt(0).startContainer;
      let n = node.nodeType === 1 ? node : node.parentElement;
      while (n && n !== richEl) {
        if (n.parentElement === richEl && n.classList.contains('wys-block')) return n;
        n = n.parentElement;
      }
      return null;
    };
    const findBlockAncestor = (node) => {
      let n = node && node.nodeType === 1 ? node : (node ? node.parentElement : null);
      while (n && n !== richEl) {
        if (n.parentElement === richEl && n.classList && n.classList.contains('wys-block')) return n;
        if (/^(P|H[1-6]|LI|TD|TH|BLOCKQUOTE|PRE)$/.test(n.tagName)) return n;
        n = n.parentElement;
      }
      return null;
    };
    const afterCommand = () => {
      refreshDirtyBlocks();
      markDirty();
    };
    const toggleInlineCode = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (range.collapsed || !richEl.contains(range.commonAncestorContainer)) return;
      const blockA = findBlockAncestor(range.startContainer);
      const blockB = findBlockAncestor(range.endContainer);
      if (!blockA || blockA !== blockB) return;
      let n = range.commonAncestorContainer;
      n = n.nodeType === 1 ? n : n.parentElement;
      let code = null;
      while (n && n !== richEl) {
        if (n.tagName === 'CODE') { code = n; break; }
        n = n.parentElement;
      }
      if (code) {
        const parent = code.parentNode;
        while (code.firstChild) parent.insertBefore(code.firstChild, code);
        parent.removeChild(code);
        return;
      }
      const wrapper = document.createElement('code');
      try {
        range.surroundContents(wrapper);
      } catch (error) {
        try {
          const frag = range.extractContents();
          wrapper.appendChild(frag);
          range.insertNode(wrapper);
        } catch (err) {
          return;
        }
      }
      const r2 = document.createRange();
      r2.selectNodeContents(wrapper);
      sel.removeAllRanges();
      sel.addRange(r2);
    };
    const convertToCodeBlock = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (!richEl.contains(range.commonAncestorContainer)) return;
      const block = findBlockAncestor(range.endContainer);
      if (!block || block.tagName === 'PRE' || block.tagName === 'TABLE' || block.tagName === 'TD' || block.tagName === 'TH') return;
      const codeText = range.toString() || (block.textContent || '');
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = codeText || '';
      pre.appendChild(code);
      if (block.parentElement === richEl && block.classList.contains('wys-block')) {
        block.innerHTML = '';
        block.appendChild(pre);
      } else {
        block.parentNode.replaceChild(pre, block);
      }
      richEl.focus();
      const r2 = document.createRange();
      r2.selectNodeContents(code);
      const sel2 = window.getSelection();
      sel2.removeAllRanges();
      sel2.addRange(r2);
    };
    const normalizeUrl = (raw) => {
      const v = (raw || '').trim();
      if (!v) return '';
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(v) || v.charAt(0) === '#' || v.charAt(0) === '/' || v.charAt(0) === '.') return v;
      if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return 'mailto:' + v;
      return 'https://' + v;
    };
    const insertLink = async () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (!richEl.contains(range.commonAncestorContainer)) return;
      let n = range.commonAncestorContainer;
      n = n.nodeType === 1 ? n : n.parentElement;
      let anchor = null;
      while (n && n !== richEl) {
        if (n.tagName === 'A') { anchor = n; break; }
        n = n.parentElement;
      }
      if (anchor) {
        const currentHref = anchor.getAttribute('href') || '';
        const currentText = anchor.textContent || '';
        const result = await showLinkDialog({ text: currentText, url: currentHref });
        richEl.focus();
        if (!result) return;
        const href = normalizeUrl(result.url);
        if (!href) return;
        anchor.setAttribute('href', href);
        anchor.textContent = result.text || href;
        afterCommand();
        return;
      }
      const savedRange = range.cloneRange();
      const selectedText = savedRange.toString();
      const result = await showLinkDialog({ text: selectedText, url: '' });
      richEl.focus();
      if (!result) return;
      const href = normalizeUrl(result.url);
      if (!href) return;
      const a = document.createElement('a');
      a.setAttribute('href', href);
      a.textContent = result.text || selectedText || href;
      try {
        savedRange.deleteContents();
        savedRange.insertNode(a);
        const r2 = document.createRange();
        r2.selectNodeContents(a);
        const sel2 = window.getSelection();
        sel2.removeAllRanges();
        sel2.addRange(r2);
      } catch (error) { /* 無視 */ }
      afterCommand();
    };
    const insertTable = (rows, cols) => {
      if (!editing || viewMode !== 'rich' || !richEl) return;
      const rCount = Math.max(1, Math.min(TABLE_GRID_ROWS, rows || 2));
      const cCount = Math.max(1, Math.min(TABLE_GRID_COLS, cols || 2));
      richEl.focus();
      const wrap = findCurrentWrapper();
      const table = document.createElement('table');
      const thead = document.createElement('thead');
      const trh = document.createElement('tr');
      for (let i = 1; i <= cCount; i++) {
        const th = document.createElement('th');
        th.textContent = EDITOR_LABELS.tableHeader + ' ' + i;
        trh.appendChild(th);
      }
      thead.appendChild(trh);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      for (let r = 1; r < rCount; r++) {
        const trb = document.createElement('tr');
        for (let i = 1; i <= cCount; i++) {
          const td = document.createElement('td');
          td.appendChild(document.createElement('br'));
          trb.appendChild(td);
        }
        tbody.appendChild(trb);
      }
      table.appendChild(tbody);
      const block = document.createElement('div');
      block.className = 'wys-block';
      block.appendChild(table);
      block.dataset.md = '';
      block.dataset.trail = '';
      block.dataset.snapHtml = '__new__';
      if (wrap && wrap.parentNode === richEl) richEl.insertBefore(block, wrap.nextSibling);
      else richEl.appendChild(block);
      let after = block.nextElementSibling;
      if (!after) {
        after = document.createElement('div');
        after.className = 'wys-block';
        after.innerHTML = '<p><br></p>';
        after.dataset.md = '';
        after.dataset.trail = '';
        after.dataset.snapHtml = after.innerHTML;
        richEl.appendChild(after);
      }
      const sel = window.getSelection();
      const r = document.createRange();
      r.selectNodeContents(trh.firstChild);
      sel.removeAllRanges();
      sel.addRange(r);
      richEl.focus();
      afterCommand();
    };
    const selectionInside = (selector) => {
      if (!richEl) return false;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return false;
      let n = sel.getRangeAt(0).startContainer;
      n = n.nodeType === 1 ? n : n.parentElement;
      while (n && n !== richEl) {
        if (n.nodeType === 1 && n.matches && n.matches(selector)) return true;
        n = n.parentElement;
      }
      return false;
    };
    const nearestListTag = () => {
      if (!richEl) return '';
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return '';
      let n = sel.getRangeAt(0).startContainer;
      n = n.nodeType === 1 ? n : n.parentElement;
      while (n && n !== richEl) {
        if (n.tagName === 'UL' || n.tagName === 'OL') return n.tagName;
        n = n.parentElement;
      }
      return '';
    };
    const findCurrentCell = () => {
      if (!richEl) return null;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return null;
      let n = sel.getRangeAt(0).startContainer;
      n = n.nodeType === 1 ? n : n.parentElement;
      while (n && n !== richEl) {
        if (n.tagName === 'TD' || n.tagName === 'TH') return n;
        n = n.parentElement;
      }
      return null;
    };
    const findCurrentTable = () => {
      const cell = findCurrentCell();
      let n = cell ? cell.parentElement : null;
      while (n && n !== richEl) {
        if (n.tagName === 'TABLE') return n;
        n = n.parentElement;
      }
      return null;
    };
    const getBlockLevel = () => {
      if (!richEl) return 0;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return 0;
      let n = sel.getRangeAt(0).startContainer;
      n = n.nodeType === 1 ? n : n.parentElement;
      while (n && n !== richEl) {
        if (/^H[1-6]$/.test(n.tagName)) return parseInt(n.tagName.charAt(1), 10);
        if (n.tagName === 'P' || n.tagName === 'LI' || n.tagName === 'BLOCKQUOTE') return 0;
        n = n.parentElement;
      }
      return 0;
    };
    const tableOp = (op) => {
      const cell = findCurrentCell();
      const table = findCurrentTable();
      if (!cell || !table || !richEl) return;
      const tr = cell.parentElement;
      const cellIndex = Array.prototype.indexOf.call(tr.children, cell);
      if (op === 'rowAbove' || op === 'rowBelow') {
        const isHead = tr.parentElement && tr.parentElement.tagName === 'THEAD';
        const newRow = document.createElement('tr');
        const count = tr.children.length;
        for (let i = 0; i < count; i++) {
          const c = document.createElement(isHead ? 'th' : 'td');
          if (isHead) c.textContent = EDITOR_LABELS.tableHeader + ' ' + (i + 1);
          newRow.appendChild(c);
        }
        if (op === 'rowAbove') tr.parentNode.insertBefore(newRow, tr);
        else tr.parentNode.insertBefore(newRow, tr.nextSibling);
      } else if (op === 'colLeft' || op === 'colRight') {
        const rows = Array.prototype.slice.call(table.querySelectorAll('tr'));
        rows.forEach((row) => {
          if (!row.children.length) return;
          const refIdx = Math.min(cellIndex, row.children.length - 1);
          const isHead = row.children[refIdx].tagName === 'TH';
          const c = document.createElement(isHead ? 'th' : 'td');
          if (isHead) c.textContent = EDITOR_LABELS.tableHeader + ' ' + (row.children.length + 1);
          const at = op === 'colLeft' ? Math.min(cellIndex, row.children.length) : Math.min(cellIndex + 1, row.children.length);
          row.insertBefore(c, row.children[at] || null);
        });
      } else if (op === 'delRow') {
        tr.parentNode.removeChild(tr);
        if (!table.querySelector('tr') && table.parentNode) table.parentNode.removeChild(table);
      } else if (op === 'delCol') {
        const rows = Array.prototype.slice.call(table.querySelectorAll('tr'));
        rows.forEach((row) => { const c = row.children[cellIndex]; if (c) row.removeChild(c); });
        if (!table.querySelector('th, td') && table.parentNode) table.parentNode.removeChild(table);
      } else if (op === 'delTable') {
        if (table.parentNode) table.parentNode.removeChild(table);
      }
      try { richEl.focus(); } catch (error) { /* 無視 */ }
      afterCommand();
    };
    const clearFormatting = () => {
      if (!editing || viewMode !== 'rich' || !richEl) return;
      richEl.focus();
      try { document.execCommand('removeFormat', false, null); } catch (error) { /* 無視 */ }
      if (getBlockLevel() > 0 || selectionInside('blockquote')) {
        try { document.execCommand('formatBlock', false, '<p>'); } catch (error) { /* 無視 */ }
      }
      afterCommand();
    };
    const findCurrentListItem = () => {
      if (!richEl) return null;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return null;
      let n = sel.getRangeAt(0).startContainer;
      n = n.nodeType === 1 ? n : n.parentElement;
      while (n && n !== richEl) {
        if (n.tagName === 'LI') return n;
        n = n.parentElement;
      }
      return null;
    };
    const setListType = (tagName) => {
      const li = findCurrentListItem();
      if (!li) return;
      const list = li.parentElement;
      if (!list || (list.tagName !== 'UL' && list.tagName !== 'OL') || !list.parentNode) return;
      let caretHost = li;
      if (list.tagName === tagName) {
        const parent = list.parentNode;
        const items = Array.prototype.slice.call(list.children);
        const frag = document.createDocumentFragment();
        items.forEach((item) => {
          if (item.tagName !== 'LI') { frag.appendChild(item); return; }
          const p = document.createElement('p');
          while (item.firstChild) {
            const child = item.firstChild;
            if (child.nodeType === 1 && (child.tagName === 'UL' || child.tagName === 'OL')) break;
            p.appendChild(child);
          }
          if (!p.childNodes.length) p.appendChild(document.createElement('br'));
          frag.appendChild(p);
          while (item.firstChild) frag.appendChild(item.firstChild);
        });
        parent.replaceChild(frag, list);
        caretHost = null;
      } else {
        const replacement = document.createElement(tagName.toLowerCase());
        while (list.firstChild) replacement.appendChild(list.firstChild);
        list.parentNode.replaceChild(replacement, list);
      }
      try {
        const sel = window.getSelection();
        if (caretHost) {
          const range = document.createRange();
          range.selectNodeContents(caretHost);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        } else if (sel) {
          sel.removeAllRanges();
        }
      } catch (error) { /* 無視 */ }
      richEl.focus();
    };
    const changeListIndent = (outdent) => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !richEl) return;
      let n = sel.getRangeAt(0).startContainer;
      n = n.nodeType === 1 ? n : n.parentElement;
      let li = null;
      while (n && n !== richEl) {
        if (n.tagName === 'LI') { li = n; break; }
        n = n.parentElement;
      }
      if (!li) return;
      const list = li.parentElement;
      if (!list || (list.tagName !== 'UL' && list.tagName !== 'OL')) return;
      if (outdent) {
        const parentLi = list.parentElement;
        if (!parentLi || parentLi.tagName !== 'LI') return;
        const outerList = parentLi.parentElement;
        if (!outerList) return;
        outerList.insertBefore(li, parentLi.nextSibling);
        if (!list.children.length && list.parentNode) list.parentNode.removeChild(list);
      } else {
        const prev = li.previousElementSibling;
        if (!prev || prev.tagName !== 'LI') return;
        let nested = prev.lastElementChild;
        if (!nested || (nested.tagName !== 'UL' && nested.tagName !== 'OL')) {
          nested = document.createElement(list.tagName.toLowerCase());
          prev.appendChild(nested);
        }
        nested.appendChild(li);
      }
      try {
        const range = document.createRange();
        range.selectNodeContents(li);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (error) { /* 無視 */ }
      richEl.focus();
    };
    const runCommand = (cmd) => {
      if (!editing || viewMode !== 'rich' || !richEl) return;
      try {
        document.execCommand('styleWithCSS', false, false);
        document.execCommand('defaultParagraphSeparator', false, 'p');
      } catch (error) { /* 無視 */ }
      richEl.focus();
      try {
        if (cmd === 'bold') document.execCommand('bold', false, null);
        else if (cmd === 'italic') document.execCommand('italic', false, null);
        else if (cmd === 'strike') document.execCommand('strikeThrough', false, null);
        else if (cmd === 'ul') setListType('UL');
        else if (cmd === 'ol') setListType('OL');
        else if (cmd === 'indent') changeListIndent(false);
        else if (cmd === 'outdent') changeListIndent(true);
        else if (/^h[1-6]$/.test(cmd)) document.execCommand('formatBlock', false, '<' + cmd + '>');
        else if (cmd === 'p') document.execCommand('formatBlock', false, '<p>');
        else if (cmd === 'quote') {
          const inside = selectionInside('blockquote');
          document.execCommand('formatBlock', false, inside ? '<p>' : '<blockquote>');
        }
        else if (cmd === 'undo') document.execCommand('undo', false, null);
        else if (cmd === 'redo') document.execCommand('redo', false, null);
        else if (cmd === 'code') toggleInlineCode();
        else if (cmd === 'codeblock') convertToCodeBlock();
        else if (cmd === 'link') { insertLink(); return; }
        else if (cmd === 'hr') document.execCommand('insertHorizontalRule', false, null);
      } catch (error) { /* 無視 */ }
      afterCommand();
    };
    // ---- 表示切替（リッチ / ソース） ----
    const setViewMode = (next, skipSync) => {
      if (!editing || !richEl || !sourceEl) return;
      const prev = viewMode;
      if (next === prev && !skipSync) return;
      closeMenus();
      if (next === 'source') {
        if (prev === 'rich' || skipSync) sourceEl.value = serializeRich();
        viewMode = 'source';
        richEl.hidden = true;
        sourceEl.hidden = false;
        if (toolbarEl) toolbarEl.hidden = true;
        setTimeout(() => { try { sourceEl.focus(); } catch (error) { /* 無視 */ } }, 0);
      } else {
        if (prev === 'source' || skipSync) buildRichContent(sourceEl.value);
        viewMode = 'rich';
        sourceEl.hidden = true;
        richEl.hidden = false;
        if (toolbarEl) toolbarEl.hidden = false;
        setTimeout(() => { try { richEl.focus(); } catch (error) { /* 無視 */ } }, 0);
      }
    };

    // ---- 记事本式メニュー ----
    const closeMenus = () => {
      openMenus.forEach((m) => { if (m && m.parentNode) m.parentNode.removeChild(m); });
      openMenus = [];
      submenuEl = null;
      if (openMenuTrigger) {
        openMenuTrigger.setAttribute('aria-expanded', 'false');
        openMenuTrigger = null;
      }
      openMenuKey = null;
    };
    const markTrigger = (btn) => {
      menuScrollTop = scrollEl ? scrollEl.scrollTop : 0;
      menuWinW = window.innerWidth;
      menuWinH = window.innerHeight;
      openMenuTrigger = btn;
      if (btn && btn.setAttribute) btn.setAttribute('aria-expanded', 'true');
    };
    const placeMenu = (menu, rect, alignRight) => {
      menu.style.left = '0px';
      menu.style.top = '0px';
      const mw = menu.offsetWidth;
      const mh = menu.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = alignRight ? rect.right - mw : rect.left;
      let top = rect.bottom + 4;
      if (left + mw > vw - 8) left = vw - mw - 8;
      if (left < 8) left = 8;
      if (top + mh > vh - 8) top = Math.max(8, rect.top - mh - 4);
      menu.style.left = Math.round(left) + 'px';
      menu.style.top = Math.round(top) + 'px';
    };
    const createMenuItem = (opts) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'np-menu-item';
      btn.setAttribute('role', 'menuitem');
      if (opts.checked) {
        const chk = document.createElement('span');
        chk.className = 'np-check';
        chk.innerHTML = ICON.check;
        btn.appendChild(chk);
      }
      const lbl = document.createElement('span');
      lbl.textContent = opts.label;
      btn.appendChild(lbl);
      if (opts.shortcut) {
        const sc = document.createElement('span');
        sc.className = 'np-shortcut';
        sc.textContent = opts.shortcut;
        btn.appendChild(sc);
      }
      if (opts.arrow) {
        const ar = document.createElement('span');
        ar.className = 'np-arrow';
        ar.innerHTML = ICON.arrow;
        btn.appendChild(ar);
      }
      if (opts.disabled) btn.disabled = true;
      btn.addEventListener('mousedown', (e) => { e.preventDefault(); });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        if (btn.disabled) return;
        if (opts.onClick) { opts.onClick(btn); return; }
        closeMenus();
        if (opts.action) opts.action();
      });
      return btn;
    };
    const selectAllContent = () => {
      if (viewMode === 'source' && sourceEl) {
        sourceEl.focus();
        sourceEl.select();
        return;
      }
      if (!richEl) return;
      richEl.focus();
      try {
        const range = document.createRange();
        range.selectNodeContents(richEl);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (error) { /* 無視 */ }
    };
    const openTopMenu = (key, btn) => {
      if (openMenuKey === key) { closeMenus(); return; }
      closeMenus();
      const richDisabled = viewMode !== 'rich';
      const defs = {
        file: [
          { label: EDITOR_LABELS.save, shortcut: 'Ctrl+S', action: () => saveNow(true) },
          { sep: true },
          { label: EDITOR_LABELS.exit, action: () => exitEditor() }
        ],
        edit: [
          { label: editorMsg('editorUndo', '撤销'), shortcut: 'Ctrl+Z', disabled: richDisabled, action: () => runCommand('undo') },
          { label: editorMsg('editorRedo', '重做'), shortcut: 'Ctrl+Y', disabled: richDisabled, action: () => runCommand('redo') },
          { sep: true },
          { label: EDITOR_LABELS.selectAll, shortcut: 'Ctrl+A', action: selectAllContent },
          { sep: true },
          { label: editorMsg('editorInlineCode', '行内代码'), disabled: richDisabled, action: () => runCommand('code') },
          { label: editorMsg('editorCodeBlock', '代码块'), disabled: richDisabled, action: () => runCommand('codeblock') },
          { label: editorMsg('editorQuote', '引用'), disabled: richDisabled, action: () => runCommand('quote') },
          { label: editorMsg('editorHr', '插入分割线'), disabled: richDisabled, action: () => runCommand('hr') }
        ],
        view: [
          { label: EDITOR_LABELS.viewRich, checked: viewMode === 'rich', action: () => setViewMode('rich') },
          { label: EDITOR_LABELS.viewSource, checked: viewMode === 'source', action: () => setViewMode('source') }
        ]
      }[key] || [];
      const menu = document.createElement('div');
      menu.className = 'np-menu';
      menu.setAttribute('role', 'menu');
      defs.forEach((def) => {
        if (def.sep) {
          const sep = document.createElement('div');
          sep.className = 'np-menu-sep';
          menu.appendChild(sep);
          return;
        }
        menu.appendChild(createMenuItem(def));
      });
      overlay.appendChild(menu);
      openMenus = [menu];
      openMenuKey = key;
      markTrigger(btn);
      placeMenu(menu, btn.getBoundingClientRect(), false);
    };
    const STYLE_ITEMS = [
      { level: 1, tag: 'h1' }, { level: 2, tag: 'h2' }, { level: 3, tag: 'h3' },
      { level: 4, tag: 'h4' }, { level: 5, tag: 'h5' }, { level: 6, tag: 'h6' },
      { level: 0, tag: 'p' }
    ];
    const applyBlockTag = (tag) => {
      if (!richEl) return;
      richEl.focus();
      try { document.execCommand('formatBlock', false, '<' + tag + '>'); } catch (error) { /* 無視 */ }
      afterCommand();
    };
    const openStyleMenu = (btn) => {
      if (openMenuKey === 'style') { closeMenus(); return; }
      closeMenus();
      const current = getBlockLevel();
      const menu = document.createElement('div');
      menu.className = 'np-menu np-style-menu';
      menu.setAttribute('role', 'menu');
      STYLE_ITEMS.forEach((item) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'np-style-item' + (item.level === current ? ' is-active' : '');
        b.dataset.level = String(item.level);
        b.textContent = EDITOR_LABELS.styleNames[item.level];
        b.addEventListener('mousedown', (e) => { e.preventDefault(); });
        b.addEventListener('click', (e) => {
          e.preventDefault();
          closeMenus();
          applyBlockTag(item.tag);
        });
        menu.appendChild(b);
      });
      overlay.appendChild(menu);
      openMenus = [menu];
      openMenuKey = 'style';
      markTrigger(btn);
      placeMenu(menu, btn.getBoundingClientRect(), false);
    };
    const openListMenu = (btn) => {
      if (openMenuKey === 'list') { closeMenus(); return; }
      closeMenus();
      const listTag = nearestListTag();
      const defs = [
        { label: EDITOR_LABELS.listBullet, checked: listTag === 'UL', action: () => runCommand('ul') },
        { label: EDITOR_LABELS.listNumbered, checked: listTag === 'OL', action: () => runCommand('ol') },
        { sep: true },
        { label: EDITOR_LABELS.indentIncrease, disabled: !listTag, action: () => runCommand('indent') },
        { label: EDITOR_LABELS.indentDecrease, disabled: !listTag, action: () => runCommand('outdent') }
      ];
      const menu = document.createElement('div');
      menu.className = 'np-menu';
      menu.setAttribute('role', 'menu');
      defs.forEach((def) => {
        if (def.sep) {
          const sep = document.createElement('div');
          sep.className = 'np-menu-sep';
          menu.appendChild(sep);
          return;
        }
        menu.appendChild(createMenuItem(def));
      });
      overlay.appendChild(menu);
      openMenus = [menu];
      openMenuKey = 'list';
      markTrigger(btn);
      placeMenu(menu, btn.getBoundingClientRect(), false);
    };
    const openTableSubmenu = (itemBtn) => {
      if (submenuEl) {
        const p = submenuEl.parentNode;
        if (p) p.removeChild(submenuEl);
        openMenus = openMenus.filter((m) => m !== submenuEl);
        submenuEl = null;
        return;
      }
      const sub = document.createElement('div');
      sub.className = 'np-menu np-submenu';
      sub.setAttribute('role', 'menu');
      [
        { label: EDITOR_LABELS.rowAbove, action: () => tableOp('rowAbove') },
        { label: EDITOR_LABELS.rowBelow, action: () => tableOp('rowBelow') },
        { sep: true },
        { label: EDITOR_LABELS.colLeft, action: () => tableOp('colLeft') },
        { label: EDITOR_LABELS.colRight, action: () => tableOp('colRight') },
        { sep: true },
        { label: EDITOR_LABELS.delRow, action: () => tableOp('delRow') },
        { label: EDITOR_LABELS.delCol, action: () => tableOp('delCol') },
        { label: EDITOR_LABELS.delTable, action: () => tableOp('delTable') }
      ].forEach((def) => {
        if (def.sep) {
          const sep = document.createElement('div');
          sep.className = 'np-menu-sep';
          sub.appendChild(sep);
          return;
        }
        sub.appendChild(createMenuItem(def));
      });
      overlay.appendChild(sub);
      openMenus.push(sub);
      submenuEl = sub;
      const rect = itemBtn.getBoundingClientRect();
      sub.style.left = '0px';
      sub.style.top = '0px';
      const sw = sub.offsetWidth;
      const sh = sub.offsetHeight;
      let left = rect.right + 2;
      if (left + sw > window.innerWidth - 8) left = Math.max(8, rect.left - sw - 2);
      let top = rect.top - 4;
      if (top + sh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - sh - 8);
      sub.style.left = Math.round(left) + 'px';
      sub.style.top = Math.round(top) + 'px';
    };
    const openTableMenu = (btn) => {
      if (openMenuKey === 'table') { closeMenus(); return; }
      closeMenus();
      tableSel = { rows: 1, cols: 1 };
      const menu = document.createElement('div');
      menu.className = 'np-menu np-table-menu';
      menu.setAttribute('role', 'menu');
      const grid = document.createElement('div');
      grid.className = 'np-table-grid';
      const cells = [];
      const paint = () => {
        cells.forEach((c) => {
          const r = Number(c.dataset.r);
          const col = Number(c.dataset.c);
          c.classList.toggle('is-sel', r <= tableSel.rows && col <= tableSel.cols);
        });
      };
      for (let r = 1; r <= TABLE_GRID_ROWS; r++) {
        for (let c = 1; c <= TABLE_GRID_COLS; c++) {
          const cell = document.createElement('button');
          cell.type = 'button';
          cell.className = 'np-table-cell';
          cell.dataset.r = String(r);
          cell.dataset.c = String(c);
          cell.setAttribute('aria-label', r + ' x ' + c);
          cell.addEventListener('mousedown', (e) => { e.preventDefault(); });
          cell.addEventListener('mouseenter', () => { tableSel = { rows: r, cols: c }; paint(); });
          cell.addEventListener('click', (e) => {
            e.preventDefault();
            const sel = { rows: r, cols: c };
            closeMenus();
            insertTable(sel.rows, sel.cols);
          });
          cells.push(cell);
          grid.appendChild(cell);
        }
      }
      paint();
      menu.appendChild(grid);
      const sep = document.createElement('div');
      sep.className = 'np-menu-sep';
      menu.appendChild(sep);
      menu.appendChild(createMenuItem({
        label: EDITOR_LABELS.tableInsert,
        onClick: () => {
          const sel = tableSel;
          closeMenus();
          insertTable(sel.rows, sel.cols);
        }
      }));
      const editItem = createMenuItem({
        label: EDITOR_LABELS.tableEdit,
        arrow: true,
        disabled: !findCurrentTable(),
        onClick: (itemBtn) => openTableSubmenu(itemBtn)
      });
      editItem.addEventListener('mouseenter', () => { if (!editItem.disabled && !submenuEl) openTableSubmenu(editItem); });
      menu.appendChild(editItem);
      overlay.appendChild(menu);
      openMenus = [menu];
      openMenuKey = 'table';
      markTrigger(btn);
      placeMenu(menu, btn.getBoundingClientRect(), true);
    };

    // ---- 画面構築・編集開始・終了 ----
    const buildOverlay = () => {
      if (overlay) return;
      overlay = document.createElement('div');
      overlay.className = 'editor-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');

      // タブバー
      const tabStrip = document.createElement('div');
      tabStrip.className = 'editor-tabstrip';
      tabEl = document.createElement('div');
      tabEl.className = 'editor-tab';
      tabEl.dataset.dirty = '0';
      const tabIcon = document.createElement('span');
      tabIcon.className = 'editor-tab-icon';
      tabIcon.innerHTML = ICON.tab;
      const tabName = document.createElement('span');
      tabName.className = 'editor-tab-name';
      tabName.textContent = currentFileName;
      tabName.title = currentFileName;
      const tabDot = document.createElement('span');
      tabDot.className = 'editor-tab-dot';
      const tabClose = document.createElement('button');
      tabClose.type = 'button';
      tabClose.className = 'editor-tab-close';
      tabClose.title = EDITOR_LABELS.exit;
      tabClose.setAttribute('aria-label', EDITOR_LABELS.exit);
      tabClose.innerHTML = ICON.close;
      tabClose.addEventListener('click', (e) => { e.preventDefault(); exitEditor(); });
      tabEl.appendChild(tabIcon);
      tabEl.appendChild(tabName);
      tabEl.appendChild(tabDot);
      tabEl.appendChild(tabClose);
      tabStrip.appendChild(tabEl);

      // メニューバー + ツールバー
      const bar = document.createElement('div');
      bar.className = 'editor-bar';
      const menubar = document.createElement('div');
      menubar.className = 'editor-menubar';
      [
        { key: 'file', label: EDITOR_LABELS.fileMenu },
        { key: 'edit', label: EDITOR_LABELS.editMenu },
        { key: 'view', label: EDITOR_LABELS.viewMenu }
      ].forEach((def) => {
        const mb = document.createElement('button');
        mb.type = 'button';
        mb.className = 'editor-menubtn';
        mb.textContent = def.label;
        mb.dataset.menu = def.key;
        mb.setAttribute('aria-haspopup', 'true');
        mb.setAttribute('aria-expanded', 'false');
        mb.addEventListener('mousedown', (e) => { e.preventDefault(); });
        mb.addEventListener('click', (e) => { e.preventDefault(); openTopMenu(def.key, mb); });
        mb.addEventListener('mouseenter', () => {
          if (openMenuKey && openMenuKey !== def.key && (openMenuKey === 'file' || openMenuKey === 'edit' || openMenuKey === 'view')) {
            openTopMenu(def.key, mb);
          }
        });
        menubar.appendChild(mb);
      });

      toolbarEl = document.createElement('div');
      toolbarEl.className = 'editor-toolbar';
      toolbarEl.setAttribute('role', 'toolbar');
      const addTool = (def) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'editor-tool';
        btn.dataset.tool = def.tool;
        btn.title = def.title;
        btn.setAttribute('aria-label', def.title);
        btn.innerHTML = def.html;
        if (def.popup) {
          btn.setAttribute('aria-haspopup', 'true');
          btn.setAttribute('aria-expanded', 'false');
        }
        btn.addEventListener('mousedown', (e) => { e.preventDefault(); });
        btn.addEventListener('click', (e) => { e.preventDefault(); def.onClick(btn); });
        toolbarEl.appendChild(btn);
        return btn;
      };
      addTool({
        tool: 'style',
        title: EDITOR_LABELS.paragraphStyle,
        popup: true,
        html: '<span class="np-h1-label">H1</span><span class="np-chevron">' + ICON.chevron + '</span>',
        onClick: openStyleMenu
      });
      addTool({
        tool: 'list',
        title: EDITOR_LABELS.listBullet,
        popup: true,
        html: ICON.list + '<span class="np-chevron">' + ICON.chevron + '</span>',
        onClick: openListMenu
      });
      addTool({
        tool: 'bold',
        title: editorMsg('editorBold', '加粗'),
        html: '<span class="np-glyph bold">B</span>',
        onClick: () => runCommand('bold')
      });
      addTool({
        tool: 'italic',
        title: editorMsg('editorItalic', '斜体'),
        html: '<span class="np-glyph italic">I</span>',
        onClick: () => runCommand('italic')
      });
      addTool({
        tool: 'strike',
        title: editorMsg('editorStrike', '删除线'),
        html: '<span class="np-glyph strike">S</span>',
        onClick: () => runCommand('strike')
      });
      addTool({
        tool: 'link',
        title: editorMsg('editorLink', '插入链接'),
        html: ICON.link,
        onClick: () => runCommand('link')
      });
      addTool({
        tool: 'table',
        title: editorMsg('editorTable', '插入表格'),
        popup: true,
        html: ICON.table + '<span class="np-chevron">' + ICON.chevron + '</span>',
        onClick: openTableMenu
      });
      addTool({
        tool: 'clear',
        title: EDITOR_LABELS.clearFormat,
        html: ICON.clear,
        onClick: () => clearFormatting()
      });

      const actions = document.createElement('div');
      actions.className = 'editor-actions';
      statusEl = document.createElement('span');
      statusEl.className = 'editor-status';
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'editor-btn primary';
      saveBtn.textContent = EDITOR_LABELS.save;
      saveBtn.addEventListener('click', () => { saveNow(true); });
      actions.appendChild(statusEl);
      actions.appendChild(saveBtn);

      bar.appendChild(menubar);
      bar.appendChild(toolbarEl);
      bar.appendChild(actions);

      scrollEl = document.createElement('div');
      scrollEl.className = 'editor-scroll';
      richEl = document.createElement('div');
      richEl.className = 'markdown-body editor-rich';
      richEl.setAttribute('contenteditable', 'true');
      richEl.setAttribute('spellcheck', 'false');
      sourceEl = document.createElement('textarea');
      sourceEl.className = 'editor-source';
      sourceEl.setAttribute('spellcheck', 'false');
      sourceEl.hidden = true;
      scrollEl.appendChild(richEl);
      scrollEl.appendChild(sourceEl);
      overlay.appendChild(tabStrip);
      overlay.appendChild(bar);
      overlay.appendChild(scrollEl);
      document.body.appendChild(overlay);

      overlay.addEventListener('pointerdown', (e) => {
        if (!openMenus.length) return;
        const t = e.target;
        if (openMenus.some((m) => m.contains(t))) return;
        if (t.closest && t.closest('.editor-menubtn, .editor-tool')) return;
        closeMenus();
      });
      overlay.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && openMenus.length) {
          e.preventDefault();
          e.stopPropagation();
          closeMenus();
        }
      });
      scrollEl.addEventListener('scroll', () => {
        if (openMenus.length && scrollEl.scrollTop !== menuScrollTop) closeMenus();
      });

      richEl.addEventListener('input', () => { refreshDirtyBlocks(); markDirty(); });
      sourceEl.addEventListener('input', () => { markDirty(); });
      richEl.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
          e.preventDefault();
          saveNow(true);
        } else if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          try { document.execCommand('insertText', false, '  '); } catch (error) { /* 無視 */ }
          afterCommand();
        }
      });
      sourceEl.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
          e.preventDefault();
          saveNow(true);
        } else if (e.key === 'Tab' && !e.shiftKey) {
          e.preventDefault();
          const start = sourceEl.selectionStart;
          const end = sourceEl.selectionEnd;
          sourceEl.setRangeText('  ', start, end, 'end');
          markDirty();
        }
      });
    };
    const closeEditor = () => {
      clearTimeout(saveTimer);
      saveTimer = null;
      closeMenus();
      if (modalEl) {
        modalEl.remove();
        modalEl = null;
      }
      if (overlay) overlay.remove();
      overlay = null;
      toolbarEl = null;
      tabEl = null;
      richEl = null;
      sourceEl = null;
      statusEl = null;
      scrollEl = null;
      editing = false;
      document.body.classList.remove('md-editor-open');
    };
    const enter = (mode) => {
      if (editing) {
        if (mode && mode !== viewMode) setViewMode(mode);
        return;
      }
      editing = true;
      dirty = false;
      savedOnce = false;
      viewMode = 'rich';
      baselineMtime = 0;
      lastSavedMd = originalMarkdownSource;
      buildOverlay();
      document.body.classList.add('md-editor-open');
      try {
        document.execCommand('styleWithCSS', false, false);
        document.execCommand('defaultParagraphSeparator', false, 'p');
      } catch (error) { /* 無視 */ }
      buildRichContent(originalMarkdownSource);
      richEl.hidden = false;
      sourceEl.hidden = true;
      toolbarEl.hidden = false;
      setStatus(handleGranted ? 'saved' : 'unauthorized');
      if (mode === 'source') setViewMode('source', false);
      setTimeout(() => {
        try { (viewMode === 'rich' ? richEl : sourceEl).focus(); } catch (error) { /* 無視 */ }
      }, 0);
      // 保存済みハンドルの復元（すでに権限が granted の場合のみ）
      (async () => {
        try {
          const stored = await loadHandleFromDb();
          if (!nameMatches(stored)) return;
          const perm = await stored.queryPermission({ mode: 'readwrite' });
          if (perm === 'granted' && await handleMatchesSource(stored)) {
            fileHandle = stored;
            handleGranted = true;
            try {
              const file = await stored.getFile();
              baselineMtime = file.lastModified || 0;
            } catch (error) { /* 無視 */ }
            if (editing) {
              if (dirty) {
                setStatus('dirty');
                scheduleAutoSave();
              } else {
                setStatus('saved');
              }
            }
          }
        } catch (error) { /* 無視 */ }
      })();
    };
    const exitEditor = async () => {
      if (!editing) return;
      const md = getMarkdown();
      const changed = md !== lastSavedMd;
      if (!changed) {
        const shouldReload = savedOnce;
        closeEditor();
        if (shouldReload) {
          // 编辑期间已保存过（自动保存/手动保存），底板预览还是旧的，需要重新载入新内容
          try { location.reload(); } catch (error) { /* 無視 */ }
        }
        return;
      }
      let ok = false;
      if (handleGranted) ok = await saveNow(false);
      else ok = await saveNow(true);
      if (ok) {
        closeEditor();
        try { location.reload(); } catch (error) { /* 無視 */ }
        return;
      }
      const choice = await showModal({
        message: EDITOR_LABELS.unsavedExit,
        buttons: [
          { value: 'keep', label: EDITOR_LABELS.keepEditing, primary: true },
          { value: 'discard', label: EDITOR_LABELS.discardExit }
        ]
      });
      if (choice === 'discard') closeEditor();
    };

    window.addEventListener('beforeunload', (e) => {
      if (!editing || !dirty) return;
      e.preventDefault();
      e.returnValue = '';
    });

    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || modalEl || e.ctrlKey === false && e.metaKey === false) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'e' || e.key === 'E')) {
        if (!editing) {
          e.preventDefault();
          enter('rich');
        }
      }
    });

    window.__localMarkdownViewerEditor = {
      enter: function(mode) { enter(mode); },
      exit: function() { exitEditor(); },
      toggleSource: function() {
        if (!editing) { enter('source'); return; }
        setViewMode(viewMode === 'rich' ? 'source' : 'rich');
      },
      isEditing: function() { return editing; },
      getMode: function() { return editing ? viewMode : 'preview'; },
      save: function() { return saveNow(true); },
      hasChanges: function() { return editing && getMarkdown() !== lastSavedMd; }
    };
  })();

  // 重い処理を非同期化してページ表示を高速化
  // requestIdleCallbackを使用（利用可能な場合）、なければsetTimeoutで代替
  const scheduleWork = window.requestIdleCallback || ((cb) => setTimeout(cb, 1));

  // KaTeXで数式をレンダリング（KaTeX有効時のみ）- 非同期処理
  if (isKatexEnabled && typeof renderMathInElement !== 'undefined') {
    scheduleWork(() => {
      const mathElements = document.querySelector('.markdown-body');
      if (mathElements) {
        try {
          // GitHub互換のヒューリスティックを適用：
          // 有効な$...$のみを\(...\)に変換してから、KaTeX auto-renderを実行
          // ルール（GitHubの実際の動作に基づく）:
          // 開始$: 直後が空白/タブでない
          // 終了$: 直前が空白/タブでない、直後が英数字でない
          // 内容: 英数字が含まれている
          const applyGitHubHeuristics = (element) => {
            const walker = document.createTreeWalker(
              element,
              NodeFilter.SHOW_TEXT,
              {
                acceptNode: (node) => {
                  // $を含まないテキストノードはスキップ
                  if (!node.nodeValue || !node.nodeValue.includes('$')) {
                    return NodeFilter.FILTER_SKIP;
                  }

                  // 親要素が見出しタグ（h1-h6）の場合はスキップ
                  let parent = node.parentElement;
                  while (parent) {
                    if (/^H[1-6]$/.test(parent.tagName)) {
                      return NodeFilter.FILTER_SKIP;
                    }
                    parent = parent.parentElement;
                  }

                  return NodeFilter.FILTER_ACCEPT;
                }
              }
            );

            const nodesToProcess = [];
            let node;
            while (node = walker.nextNode()) {
              nodesToProcess.push(node);
            }

            nodesToProcess.forEach(textNode => {
              let text = textNode.nodeValue;

              // markdown-it-katex の公式ヒューリスティックを実装:
              // - 開始$: 直前が空白/タブでない、直後が空白/タブでない
              // - 終了$: 直前が空白/タブでない、直後が数字でない

              // $...$を検出して、有効なペアのみを\(...\)に変換
              const dollarPositions = [];
              for (let i = 0; i < text.length; i++) {
                if (text[i] === '$') {
                  const prevChar = i > 0 ? text.charCodeAt(i - 1) : null;
                  const nextChar = i < text.length - 1 ? text.charCodeAt(i + 1) : null;

                  // can_open: 直後が空白/タブでない（GitHub互換: 直前チェックなし）
                  const canOpen = (nextChar !== null && nextChar !== 0x20 && nextChar !== 0x09);

                  // can_close: 直前が空白/タブでなく、直後が英数字でない（GitHub拡張）
                  const isAlphanumeric = (charCode) => {
                    return (charCode >= 0x30 && charCode <= 0x39) || // 0-9
                           (charCode >= 0x41 && charCode <= 0x5A) || // A-Z
                           (charCode >= 0x61 && charCode <= 0x7A);   // a-z
                  };
                  const canClose = (prevChar !== null && prevChar !== 0x20 && prevChar !== 0x09) &&
                                   (nextChar === null || !isAlphanumeric(nextChar));

                  dollarPositions.push({ index: i, canOpen, canClose });
                }
              }

              // 有効なペアを見つけて変換（markdown-it-katexと同じロジック）
              // 隣接する$同士のみをペアにする（間に別の$がある場合はペア不成立）
              const pairs = [];
              let i = 0;
              while (i < dollarPositions.length - 1) {
                const openPos = dollarPositions[i];
                const nextPos = dollarPositions[i + 1];

                // 開始$がcan_openで、次の$がcan_closeの場合のみペア成立
                if (openPos.canOpen && nextPos.canClose) {
                  pairs.push({ start: openPos.index, end: nextPos.index });
                  i += 2; // ペアをスキップして次へ
                } else {
                  i++; // この$はペアにならないので次へ
                }
              }

              // 後ろから置換（インデックスがずれないように）
              for (let i = pairs.length - 1; i >= 0; i--) {
                const { start, end } = pairs[i];
                const content = text.substring(start + 1, end);

                // 内容に英数字が含まれているかチェック（GitHub互換）
                // 英数字が含まれていない場合は数式として認識しない
                const hasAlphanumeric = /[a-zA-Z0-9]/.test(content);
                if (!hasAlphanumeric) {
                  continue; // このペアはスキップ
                }

                const replacement = `\\(${content}\\)`;
                text = text.substring(0, start) + replacement + text.substring(end + 1);
              }

              textNode.nodeValue = text;
            });
          };

          // ヒューリスティックを適用（$...$を\(...\)に変換）
          applyGitHubHeuristics(mathElements);

          // KaTeX auto-renderを実行
          renderMathInElement(mathElements, {
            delimiters: [
              { left: '$$', right: '$$', display: true },   // ディスプレイ数式
              // { left: '$', right: '$', display: false }, // 無効化（ヒューリスティックで\(...\)に変換済み）
              { left: '\\[', right: '\\]', display: true }, // ディスプレイ数式（LaTeX形式）
              { left: '\\(', right: '\\)', display: false } // インライン数式（LaTeX形式）
            ],
            throwOnError: false, // エラーが発生してもレンダリングを継続
            errorColor: '#cc0000', // エラー時の色
            strict: 'warn', // セキュリティ: 非推奨コマンドに警告を出す
            trust: false, // セキュリティ: 信頼されていないコマンド（\url, \href等）を許可しない
            maxSize: 500, // セキュリティ: 数式の最大サイズを制限（DoS攻撃対策）
            maxExpand: 1000, // セキュリティ: マクロ展開の最大回数を制限（DoS攻撃対策）
            ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'], // コードブロック、インラインコード、見出しで$記号の誤検知を防ぐ
            ignoredClasses: ['no-math'] // 特定のクラスで数式処理を無効化可能に
          });

        } catch (err) {
          // KaTeXレンダリングエラーは無視（ページ表示は継続）
          console.error('KaTeXレンダリングエラー:', err);
        }
      }
    });
  }

  // Mermaidダイアグラムの初期化と描画（同期処理）
  if (typeof mermaid !== 'undefined') {
    // Mermaidの設定
    // 常にデフォルトテーマ（ライトモード）を使用
    const mermaidConfig = {
      startOnLoad: false,
      theme: 'default',
      securityLevel: 'strict',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif'
    };

    mermaid.initialize(mermaidConfig);

    // 元のMermaidコードを保存（リサイズ時の再描画用）
    const mermaidOriginalCodes = [];
    const mermaidElements = document.querySelectorAll('.mermaid');
    mermaidElements.forEach((element) => {
      mermaidOriginalCodes.push(element.textContent);
    });

    // Mermaidダイアグラムを描画する関数
    function renderMermaidDiagrams() {
      const elements = document.querySelectorAll('.mermaid');
      if (elements.length > 0) {
        // 既存のSVGをクリアして元のコードに戻す
        elements.forEach((element, index) => {
          if (index < mermaidOriginalCodes.length) {
            element.innerHTML = '';
            element.textContent = mermaidOriginalCodes[index];
            element.removeAttribute('data-processed');
          }
        });

        // 描画を実行
        mermaid.run({
          querySelector: '.mermaid'
        }).catch(err => {
          // Mermaid描画エラーは無視（ページ表示は継続）
        });
      }
    }

    // 初回描画
    if (mermaidElements.length > 0) {
      mermaidElements.forEach((element, index) => {
        const id = `mermaid-diagram-${index}`;
        element.setAttribute('id', id);
      });
      renderMermaidDiagrams();
    }

    // ウィンドウリサイズ時に再描画（debounce処理付き）
    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        renderMermaidDiagrams();
      }, 300); // 300ms後に再描画
    });
  }

})();
