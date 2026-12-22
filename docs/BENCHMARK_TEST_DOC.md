# Ink2Web-Lite Handwriting Benchmark & Regression Test Document

Use this 4-page worksheet to test Ink2Web-Lite across different vision models (local Ollama 3B–4B, local 8B+, and Purdue GenAI Studio) and across code/prompt updates. Each page fits cleanly on one sheet of letter paper or one iPad/GoodNotes page, so you can test pages individually or export your handwritten pages as a 4-page PDF.

## How to Copy by Hand (Tips)

- **Write naturally** at your normal lecture pace; don't try to typeset like a computer.
- **Colors:** Use a **second ink color** (e.g., red or blue pen) anywhere marked **`[red]`** or **`[blue]`** so you can verify color extraction.
- **Marks:** Draw real curly braces (`⏟` / `⏞`) for underbraces and overbraces, arrows (`←` / `↖`) for both end-of-line and mid-equation annotations, underlines under underlined words, and a rectangle around boxed results.
- **Graphs:** Draw the two sketches roughly by hand with axis labels and nearby prose — do **not** put the nearby prose inside the axes box (this tests figure cropping, alt-text separation, and mathematical SVG redraw).

---

## Page 1 — Calculus: Improper Integral & Laplace Transform of $1$

### What to write by hand

1. Heading: **`Laplace Transform of 1`** (underline the heading or write it larger).
2. Sentence: `By definition, the ` **`<u>improper</u>`** ` integral is:` (underline `improper`).
3. Equation line 1, with an **arrow from the right** pointing back toward $dt$:
   - Write: $\mathcal{L}\{1\} = \int_0^\infty 1 \cdot e^{-st}\,dt$
   - Draw `↖` or `←` at the right end of that line with: `variable is t so s is a "constant"`
4. Aligned continuation lines:
   - $= \lim_{a \to \infty} \int_0^a e^{-st}\,dt = \lim_{a \to \infty} -\frac{1}{s} e^{-st}\Big|_0^a$
   - $= \lim_{a \to \infty} -\frac{1}{s} e^{-sa} + \frac{1}{s}$
     - Draw a **long underbrace** under $\lim_{a \to \infty} -\frac{1}{s} e^{-sa}$ labeled:
       `for the integral to converge, this limit MUST exist`
     - Or on a second evaluation line, draw a **short condition underbrace**:
       $= \underbrace{\lim_{a \to \infty} -\frac{1}{s} e^{-sa}}_{\to 0 \text{ if } s > 0} + \frac{1}{s}$
5. **Boxed final result:**
   $\boxed{\mathcal{L}\{1\} = \frac{1}{s},\quad s > 0}$
   Next to it in **`[red]`**: `diverges if s ≤ 0`
6. **Graph 1 (sketch below):**
   - Draw axes $t$ (horizontal, $t \ge 0$) and $y$ (vertical).
   - Sketch a decaying exponential curve $y = e^{-t}$ starting at $(0, 1)$ and approaching $0$ as $t \to \infty$.
   - Draw a vertical dashed line at $t = a$ and shade the region under the curve from $0$ to $a$.
   - Right beside or below the sketch, write one sentence of notes: `Area from 0 to a approaches 1 as a goes to infinity.`

### Golden Reference Source (Page 1)

```markdown
## Laplace Transform of 1

By definition, the <u>improper</u> integral is:

$$\mathcal{L}\{1\} = \int_0^\infty 1 \cdot e^{-st}\,dt \quad \leftarrow\ \text{variable is } t \text{ so } s \text{ is a ``constant''}$$

$$\begin{aligned}
&= \lim_{a \to \infty} \int_0^a e^{-st}\,dt = \lim_{a \to \infty} -\frac{1}{s} e^{-st}\Big|_0^a \\
&= \underbrace{\lim_{a \to \infty} -\frac{1}{s} e^{-sa}}_{\text{for the integral to converge, this limit MUST exist}} + \frac{1}{s} \\
&= \underbrace{\lim_{a \to \infty} -\frac{1}{s} e^{-sa}}_{\to 0 \text{ if } s > 0} + \frac{1}{s}
\end{aligned}$$

$$\boxed{\mathcal{L}\{1\} = \frac{1}{s},\quad s > 0}$$

[[red: diverges if $s \le 0$]]

[[FIGURE: Graph of the decaying exponential curve y = e^(-t) for t >= 0 starting at (0, 1) with the region under the curve from 0 to a shaded.]]

Area from $0$ to $a$ approaches $1$ as $a$ goes to $\infty$.
```

---

## Page 2 — Linear Algebra: Eigenvalues, Eigenvectors & Diagonalization

### What to write by hand

1. Heading: **`Diagonalizing a 2x2 Matrix`**
2. Matrix & characteristic equation:
   - $A = \begin{bmatrix} 4 & -1 \\ 2 & 1 \end{bmatrix}$
   - $\det(A - \lambda I) = \overbrace{\lambda^2 - 5\lambda + 6}^{\text{characteristic polynomial}} = (\lambda - 2)(\lambda - 3) = 0$
     (Draw a curly **overbrace** above $\lambda^2 - 5\lambda + 6$ with `characteristic polynomial`.)
3. Eigenvalue definition with **mid-equation pointer arrows**:
   - Write $A\vec{v} = \lambda\vec{v}$
   - Draw an arrow from `eigenvalue` pointing to $\lambda$.
   - Draw an arrow from `eigenvector (v ≠ 0)` pointing to $\vec{v}$.
4. **2-column table** (draw horizontal & vertical divider lines):

   | Eigenvalue | Eigenvector |
   | --- | --- |
   | $\lambda_1 = 2$ | $\begin{bmatrix} 1 \\ 2 \end{bmatrix}$ |
   | $\lambda_2 = 3$ | $\begin{bmatrix} 1 \\ 1 \end{bmatrix}$ |

5. Diagonalization with **two side-by-side underbraces**:
   - $A = \underbrace{P}_{\text{columns are eigenvectors}} \, \underbrace{D}_{\text{diagonal matrix of }\lambda_i} P^{-1}$
6. Skipped steps (vertical dots `⋮`) followed by **boxed power formula**:
   - $\vdots$
   - $\boxed{A^n = P D^n P^{-1}}$

### Golden Reference Source (Page 2)

```markdown
## Diagonalizing a $2 \times 2$ Matrix

$$A = \begin{bmatrix} 4 & -1 \\ 2 & 1 \end{bmatrix}$$

$$\det(A - \lambda I) = \overbrace{\lambda^2 - 5\lambda + 6}^{\text{characteristic polynomial}} = (\lambda - 2)(\lambda - 3) = 0$$

$$A\vec{v} = \lambda\vec{v}$$
[[note: \lambda | eigenvalue]]
[[note: \vec{v} | eigenvector ($\vec{v} \ne \vec{0}$)]]

| Eigenvalue | Eigenvector |
| --- | --- |
| $\lambda_1 = 2$ | $\begin{bmatrix} 1 \\ 2 \end{bmatrix}$ |
| $\lambda_2 = 3$ | $\begin{bmatrix} 1 \\ 1 \end{bmatrix}$ |

$$A = \underbrace{P}_{\text{columns are eigenvectors}} \underbrace{D}_{\text{diagonal matrix of } \lambda_i} P^{-1}$$

$$\vdots$$

$$\boxed{A^n = P D^n P^{-1}}$$
```

---

## Page 3 — ODE: Damped Harmonic Oscillator

### What to write by hand

1. Heading: **`Forced Damped Vibration`**
2. Governing ODE with **four pointer arrows** pointing to $m$, $c$, $k$, and $\omega$:
   - $m u'' + c u' + k u = F_0 \cos(\omega t)$
   - Arrows: `mass` → $m$, `damping` → $c$, `spring constant` → $k$, `driving frequency` → $\omega$
3. Piecewise classification (`cases` left brace):
   - $\text{Damping} = \begin{cases} c^2 - 4mk > 0, & \text{overdamped} \\ c^2 - 4mk = 0, & \text{critically damped} \\ c^2 - 4mk < 0, & \text{underdamped} \end{cases}$
4. General solution with **both an underbrace and an overbrace** in the same equation:
   - $u(t) = \underbrace{C_1 e^{-t}\cos(2t) + C_2 e^{-t}\sin(2t)}_{\text{transient (decays as } t \to \infty\text{)}} + \overbrace{A\cos(\omega t - \delta)}^{\text{steady-state response}}$
5. Short prose note with **`<u>underline</u>`** and **`[blue]`** ink:
   - `As $t \to \infty$, the ` **`<u>transient term vanishes</u>`** ` and ` **`[blue]`** `only the steady-state oscillation remains.`
6. **Graph 2 (sketch below):**
   - Draw axes $t$ (horizontal, $t \ge 0$) and $u(t)$ (vertical).
   - Sketch a decaying oscillation starting at $(0, 1)$, crossing the $t$-axis several times with shrinking amplitude.
   - Draw dashed upper and lower decay envelopes $\pm e^{-0.4t}$ framing the oscillation.
   - Right beside the graph, write: `envelope decays to 0`

### Golden Reference Source (Page 3)

```markdown
## Forced Damped Vibration

$$mu'' + cu' + ku = F_0 \cos(\omega t)$$
[[note: m | mass]]
[[note: c | damping]]
[[note: k | spring constant]]
[[note: \omega | driving frequency]]

$$\text{Damping} = \begin{cases} c^2 - 4mk > 0, & \text{overdamped} \\ c^2 - 4mk = 0, & \text{critically damped} \\ c^2 - 4mk < 0, & \text{underdamped} \end{cases}$$

$$u(t) = \underbrace{C_1 e^{-t}\cos(2t) + C_2 e^{-t}\sin(2t)}_{\text{transient (decays as } t \to \infty\text{)}} + \overbrace{A\cos(\omega t - \delta)}^{\text{steady-state response}}$$

As $t \to \infty$, the <u>transient term vanishes</u> and [[blue: only the steady-state oscillation remains]].

[[FIGURE: Graph of an underdamped oscillation u(t) versus t >= 0 starting at (0, 1) with shrinking peaks bounded by dashed upper and lower decay envelopes.]]

envelope decays to $0$
```

---

## Page 4 — PDE: 1D Heat Equation & Separation of Variables

### What to write by hand

1. Heading: **`1D Heat Equation`**
2. PDE with boundary & initial conditions:
   - $\frac{\partial u}{\partial t} = \alpha^2 \frac{\partial^2 u}{\partial x^2}, \quad 0 < x < L,\ t > 0$
   - Boundary conditions: $u(0, t) = 0, \quad u(L, t) = 0$
   - Initial condition: $u(x, 0) = f(x)$
3. Separation of variables step with an **end-of-line arrow comment**:
   - Let $u(x, t) = X(x)T(t)$:
   - $\frac{T'(t)}{\alpha^2 T(t)} = \frac{X''(x)}{X(x)} = -\lambda$ `← left depends only on t, right only on x, so both MUST be constant`
4. Superposition series with **two underbraces** under the spatial and time factors:
   - $u(x, t) = \sum_{n=1}^{\infty} b_n \underbrace{\sin\!\left(\frac{n\pi x}{L}\right)}_{\text{spatial mode}} \underbrace{e^{-\left(\frac{n\pi\alpha}{L}\right)^2 t}}_{\text{exponential decay in time}}$
5. Numbered summary list (`1.`, `2.`):
   1. Fourier coefficients: $b_n = \frac{2}{L} \int_0^L f(x)\sin\!\left(\frac{n\pi x}{L}\right) dx$
   2. Long-time limit: $u(x, t) \to 0$ as $t \to \infty$ (temperature settles to $0$).

### Golden Reference Source (Page 4)

```markdown
## 1D Heat Equation

$$\frac{\partial u}{\partial t} = \alpha^2 \frac{\partial^2 u}{\partial x^2}, \quad 0 < x < L,\ t > 0$$

Boundary conditions: $u(0, t) = 0$, $u(L, t) = 0$. Initial condition: $u(x, 0) = f(x)$.

Let $u(x, t) = X(x)T(t)$:

$$\frac{T'(t)}{\alpha^2 T(t)} = \frac{X''(x)}{X(x)} = -\lambda \quad \leftarrow\ \text{left depends only on } t \text{, right only on } x \text{, so both MUST be constant}$$

$$u(x, t) = \sum_{n=1}^{\infty} b_n \underbrace{\sin\!\left(\frac{n\pi x}{L}\right)}_{\text{spatial mode}} \underbrace{e^{-\left(\frac{n\pi\alpha}{L}\right)^2 t}}_{\text{exponential decay in time}}$$

1. Fourier coefficients: $b_n = \frac{2}{L} \int_0^L f(x)\sin\!\left(\frac{n\pi x}{L}\right) dx$
2. Long-time limit: $u(x, t) \to 0$ as $t \to \infty$ (temperature settles to $0$).
```

---

## Regression Scoring Checklist

Grade each item **Pass / Minor fix / Fail** when comparing models or verifying a release:

| # | Feature / Edge Case | Page | Everyday 4B | Large 8B+ | GenAI Studio | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Look-alike characters (`s` vs `5`, `t` vs `+`, `1` vs `l`, `\alpha`, `\lambda`, `\omega`) | 1–4 | | | | |
| 2 | Evaluation bar `\Big\|_0^a` & limits on `\int`, `\lim`, `\sum` | 1, 4 | | | | |
| 3 | Long underbrace auto-wraps to `\substack` without clipping | 1 | | | | |
| 4 | Short condition underbrace (`\to 0 if s > 0`) stays compact | 1 | | | | |
| 5 | End-of-line arrow comment (`\quad \leftarrow\ \text{...}`) stays inline | 1, 4 | | | | |
| 6 | Overbrace (`\overbrace{...}^{\text{...}}`) preserved | 2, 3 | | | | |
| 7 | Combined underbrace + overbrace in one equation | 3 | | | | |
| 8 | Two side-by-side underbraces in one equation | 2, 4 | | | | |
| 9 | Mid-equation pointer arrows (`[[note: term | note]]` → clean wording) | 2, 3 | | | | |
| 10 | Boxed formulas (`\boxed{...}`) & vertical dots (`\vdots`) | 1, 2 | | | | |
| 11 | Matrix (`\begin{bmatrix}`), pipe table, and `\begin{cases}` | 2, 3 | | | | |
| 12 | Underlines (`<u>...</u>`) and ink colors (`[[red: ...]]`, `[[blue: ...]]`) | 1, 3 | | | | |
| 13 | Partial derivatives (`\partial u / \partial t`) & numbered list | 4 | | | | |
| 14 | Graph 1 & Graph 2 crops + nearby prose kept out of alt text | 1, 3 | | | | |
| 15 | SVG redraw / HTML & LMS export clean (0 LaTeX warnings) | 1–4 | | | | |
