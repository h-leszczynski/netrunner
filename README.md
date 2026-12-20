# NetRunner Protocol

Visualizador de áudio para sets de música eletrônica. Roda no navegador, escuta o áudio de uma guia e desenha numa grade de células, no estilo painel de LED. Um autopilot escolhe e mistura os efeitos acompanhando o andamento, os breakdowns e os drops.

Sem dependências e sem build: HTML, CSS e módulos JavaScript.

## Como rodar

Módulos JavaScript e captura de áudio exigem `http://localhost` ou HTTPS. Abrir o `index.html` direto do disco não funciona.

```
cd pasta-do-projeto
python3 -m http.server 8080
```

Depois abra `http://localhost:8080` no Chrome ou no Edge, no computador. O Live Server do VS Code também serve.

## Como usar

1. Deixe o set tocando em outra guia do navegador.
2. Clique em **START LIVE MODE**, escolha essa guia e ative "Compartilhar também o áudio da guia".
3. O autopilot liga sozinho. Em poucos segundos o BPM aparece no monitor e a luz verde passa a piscar na batida.

O volume da fonte não importa: a análise se calibra pelo que ouve.

| Controle | O que faz |
|---|---|
| AUTO | Liga e desliga o autopilot. Desligado, só aparece o que você ligar à mão. |
| EFFECTS | Abre o painel de efeitos. Com o autopilot ligado, cada clique alterna entre automático, forçado ligado (verde) e forçado desligado (vermelho). |
| Alvo | Marca o tempo forte: a batida que está tocando passa a ser o início da frase. O autopilot já faz isso sozinho em cada drop e em cada breakdown. |
| Tela cheia | Entra e sai da tela cheia. A tela não apaga enquanto estiver capturando. |
| Olho, ou tecla H | Esconde e mostra o painel. |
| Ajustes | Paletas por vibe, cor por tom musical e complexidade das cenas. |
| MID / HIGH | Tamanho das células da grade. |

## Como funciona

```
guia capturada
   └─ AudioWorklet (thread de áudio)       js/audio/worklets + js/audio/dsp/featureExtractor.js
        um quadro de medidas a cada ~11 ms: níveis por banda, ataques, centroide, notas
   └─ AudioBrain                            js/audio/dsp/
        SignalAnalyzer     energia e níveis de 0 a 1 relativos ao próprio set; kick, clap, chimbal
        TempoTracker       andamento e fase da batida; segue rodando nos breakdowns
        StructureDetector  FLOW, LOCKED, BREAK, BUILDUP, DROP e a vibe
        KeyDetector        tom musical, lento e estável
   └─ Analysis                              js/audio/analysis.js   publica tudo em State, uma vez por passo
   └─ AutoPilot                             js/logic/autopilot.js  monta o deck, troca a cena, move os faders
   └─ Renderer + efeitos                    js/visuals/            escrevem na grade; a grade é desenhada no canvas
```

Pontos que valem saber antes de mexer:

- **Passo fixo.** A simulação avança 60 passos por segundo, seja qual for a taxa da tela. As constantes dos efeitos estão ajustadas para esse ritmo.
- **Tudo relativo.** `State.energy` vale cerca de 0,85 quando o som está tão alto quanto os trechos altos do set. Nada depende do volume absoluto.
- **Estrutura pelo kick.** Breakdown é o kick sair. Drop é o kick voltar com a mixagem cheia depois de pelo menos 8 batidas sem ele.
- **Frase.** A contagem de frase recomeça em cada drop e em cada breakdown. As cenas trocam em múltiplos de 8 batidas dessa contagem.
- **Só o `State` atravessa as camadas.** Os efeitos leem `State`. Ninguém além de `Controls` toca no DOM.

## Onde ajustar

| O que | Onde |
|---|---|
| Quais efeitos cada vibe usa, pares proibidos, tempo de cada cena | constantes no topo de `js/logic/autopilot.js` |
| Frequência dos acentos com filtros | `ACCENT_CHANCE` em `js/logic/autopilot.js` |
| Limites que definem cada vibe | `_updateVibe` em `js/audio/dsp/structureDetector.js` |
| Quando um drop conta | constantes no topo de `js/audio/dsp/structureDetector.js` |
| Faixa de andamentos aceita | `BPM_MIN` e `BPM_MAX` em `js/audio/dsp/tempoTracker.js` |
| Paletas | `PALETTES` em `js/visuals/colors.js` |
| Lista de efeitos e velocidade dos faders | `FX` em `js/state.js` |

## Bancada de testes

A análise de áudio tem testes que rodam sem navegador:

```
node tools/bench/run.mjs
```

Ela sintetiza sets com estrutura conhecida, em vários gêneros e andamentos, passa pelo mesmo código que o app usa e confere andamento, posição da batida, kicks, breakdowns e drops. Cada cenário roda em volume cheio e 40 dB abaixo, e o resultado tem de ser o mesmo. Use antes e depois de mexer em qualquer coisa de `js/audio/dsp/`.

## Limites conhecidos

- Só Chrome e Edge no computador capturam áudio de guia.
- O relógio assume compasso 4/4. Faixas em métrica composta podem travar em 4/3 do andamento.
- Drum and bass costuma travar na metade do andamento. O pulso continua em cima da batida.
- Faixas lentas, abaixo de uns 95 BPM, podem ser lidas no dobro do andamento.
- Num trecho só com kick, o estalo do kick pode ser lido como clap.
- Uma nota de baixo tão forte quanto o kick conta como batida grave e também gera uma onda.

## Publicação

O site é o `index.html` mais as pastas `css` e `js`. `tools`, `package.json` e os arquivos `.md` não precisam subir.
