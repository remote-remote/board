---
headline: Showing every block type
---
# Fixture

A board with every block type, for `test/page.test.js` and for checking the page by hand. It has **prose**, a [link](https://example.com), and `code`.

```evidence kind=measured source="pnpm test"
claim: Every block type is on this board.
```

```view name="Answers"
```

```decision id=pick
question: Which way?
evidence: inferred, from the code
options:
  - a: Option A | recommended | The smaller change
  - b: Option B
```

```checklist id=set
question: Which follow-ups?
items:
  - x: First | recommended
  - y: Second
```

```question id=why
question: Anything else?
placeholder: Say more
```

```approve id=ship
question: Ship this file?
file: note.txt:1-2
```

```view name="Shown"
```

```file path=note.txt title="A note"
```

```log path=note.txt tail=2
```

```diff repo=../.. range=HEAD paths=package.json
```

```mermaid title="Loop"
flowchart LR
  ask[board ask] --> page[Page] --> wait[board wait]
```

```html title="Inline mockup"
<div style="padding: 16px; border: 1px solid var(--border)">A card</div>
```

```html path=mock.html title="Mockup from a file"
```

```timeline path=work title="Work" actions=work-stub
```

```cards path=work title="Running" actions=work-stub
```

```reply to=000000
replies:
  - Done.
```
