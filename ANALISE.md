# NetRunner Protocol: análise e refatoração

Henrique, este é o registro do que avaliei e do que mudei no projeto na madrugada de 12/10/2026. O resumo abaixo basta para decidir o que fazer primeiro. O resto é referência.

## Resumo

**O que acho do projeto.** A ideia é boa e a parte mais valiosa já estava escrita: o conjunto de regras do autopilot pensa como um VJ. Ele monta decks por clima, proíbe combinações que brigam entre si, segura cada cena por um tempo que depende do clima e prepara o drop durante o breakdown. O que não se sustentava era a base em que essas regras se apoiavam. O relógio de batidas não acompanhava a música e toda a leitura de áudio mudava com o volume da fonte.

**O que fiz.** Mantive a identidade visual e as regras do autopilot e refiz a base de áudio. O projeto agora detecta o andamento de verdade, reconhece breakdown e drop pela presença do kick e se comporta igual em qualquer volume. Corrigi os bugs que encontrei, removi o código morto e as duas bibliotecas externas, e deixei uma bancada de testes dentro do projeto.

**O que falta você conferir.** Uma coisa eu não consegui testar: o som real chegando pela captura de guia. O Chrome automatizado entrega essa captura muda. Testei de verdade o botão de iniciar e parar, e testei toda a análise com áudio injetado no mesmo ponto de entrada que a captura usa. O primeiro teste com um set tocando em outra guia é seu. O roteiro está na seção 6 e leva cinco minutos.

**Como voltar atrás.** A sua cópia do projeto continua sendo o original. Não criei repositório git e não fiz commit.

## 1. Como avaliei

- Li os 29 arquivos do projeto original.
- Rodei o original no Chrome sem interface, numa cópia sem a tag do Analytics, e alimentei o caminho real de áudio com um set sintético de estrutura conhecida: 128 BPM, dois breakdowns e dois drops, em três volumes.
- Desenvolvi a análise nova contra 14 cenários sintéticos em vários gêneros e contra 38 faixas eletrônicas reais de licença livre com andamento oficial publicado.
- Repeti na versão nova o mesmo teste de navegador do original, para comparar número com número.
- Na versão nova testei também o botão real de iniciar e parar, redimensionar a janela e trocar a resolução durante o live, e deixar a aba em segundo plano.

Não verificado: áudio real pela captura de guia, e qualquer avaliação visual com música de verdade tocando. As capturas de tela que vi são do set sintético.

## 2. O que encontrei no projeto original

### O que já era bom

- **As regras do autopilot.** Decks por vibe, pares de efeitos proibidos com justificativa, limite de efeitos pesados, breakdown que começa mínimo e cresce, impacto de drop com tempo de recarga, aquecimento no começo do set. Isso é gosto codificado e é o que diferencia o projeto de um visualizador comum.
- **Uma linguagem visual só.** Todos os efeitos escrevem na mesma grade de células, que decai sozinha. O resultado é coerente e barato: desenhar um quadro custou menos de 1 ms no meu teste.
- **O modelo de faders.** Cada camada tem alvo, valor atual e velocidade, e o operador pode deixar no automático, forçar ligado ou forçar desligado.
- **A captura de guia.** Para sets tocando no YouTube ou no SoundCloud é a entrada com menos atrito possível.
- **Cuidados de uso real.** Tela que não apaga, cursor que some, atalho para esconder o painel.

### O problema central

No modo live, que era o único modo que restava, ninguém definia o andamento. O carregamento de arquivo e o tap tempo tinham sido removidos da interface, então o BPM ficava em 120 para sempre. A "batida" saía de duas fontes misturadas: um metrônomo de 120 que não ouvia nada e um disparo sempre que a energia passava de um valor absoluto.

O efeito disso, medido com um set de 128 BPM:

| Volume da fonte | Batidas contadas por minuto | Distância típica da batida real |
|---|---|---|
| Master alto | 176 | 113 ms |
| 7 dB abaixo | 174 | 116 ms |
| 14 dB abaixo | 121 | 140 ms |

Uma batida a 128 BPM dura 469 ms, então uma distância típica perto de 117 ms é o que se espera de um relógio sem relação nenhuma com a música. Tudo o que o autopilot fazia "por frase" contava essas batidas: troca de cena a cada 32, 64 ou 96, alinhamento em compasso, recarga do drop.

O `BeatAlignChecker` era a tentativa de consertar isso, e a ideia por trás dele é a melhor do projeto: usar as mudanças de estrutura para descobrir onde a frase começa. Só que a correção deslocava a fase em múltiplos inteiros do intervalo da batida, o que não muda fase nenhuma, e nunca mexia no contador.

### Demais achados

| # | Achado | Evidência | Gravidade |
|---|---|---|---|
| 1 | Toda decisão usava limiares absolutos sobre níveis sem calibração. | No set de teste: breakdown nunca reconhecido em volume alto, drops nunca reconhecidos nos dois volumes mais baixos. | Crítica |
| 2 | O efeito de kick ficava mudo nos drops. | O limiar adaptativo era 1,3 vez a média do grave. Com a média acima de 196 ele passava de 255, o teto da escala. Camada ativa em 0% dos quadros dos drops, nos três volumes. | Alta |
| 3 | Parar o modo live quebrava. | Alerta "Erro Crítico no Handler", botão preso em STOP LIVE e a captura continuava ativa no navegador. Reproduzido com o botão real. | Alta |
| 4 | O impacto do drop se cancelava sozinho. | Os picos de Zap e Warp eram definidos e, na mesma função, a troca de cena zerava os dois. | Média |
| 5 | A banda de "grave" ia até uns 690 Hz. | Um trecho só com pad lia 218 de 255 de grave, contra 233 com kick e baixo. | Média |
| 6 | Os acentos "reativos" eram periódicos. | A média usada no "pico relativo" nunca era preenchida, então o limiar era fixo em 0,48. Um filtro disparava a cada 1,6 a 2 s, com ou sem pico. | Média |
| 7 | O tom musical era lido em trechos de 93 ms. | Com um acorde fixo de lá menor, a leitura trocou de tom 12 a 19 vezes em 97 s. | Média |
| 8 | "Danceability" era decorativo. | A biblioteca devolveu zero nas 300 chamadas. O número na tela era o volume multiplicado por cinco, e nenhuma decisão o usava. | Média |
| 9 | Prism e Zap nunca pintaram as próprias cores. | Gravavam a cor como texto e o desenho esperava um objeto. O canvas ignorava e repetia a cor da célula anterior. | Média |
| 10 | Tudo era contado por quadro. | Numa tela de 120 Hz os fades durariam a metade e cada batida seria vista duas vezes. Verificado por simulação, não em tela real. | Média |
| 11 | A captura aceitava o padrão do navegador, que trata o áudio como voz. | A faixa capturada reportava controle automático de ganho, supressão de ruído e cancelamento de eco ligados, em mono. | Média |
| 12 | Células encolhidas não voltavam ao tamanho. | Só a escala acima de 1 era corrigida. O que Noise, Glitch, Zap e Warp encolhiam ficava pequeno até outro efeito mexer. | Baixa |
| 13 | Três classificações com nomes cruzados. | Havia comparações de contexto com valores que só a vibe assume, e `BUILD` onde o estado se chama `BUILDUP`. Esses ramos nunca rodavam. | Baixa |
| 14 | Código morto e peso inútil. | 8 dos 26 arquivos JS fora do grafo de imports, um CSS antigo sem uso, 2,5 MB de Magenta carregados e nunca usados, um arquivo de rascunho de assistente de IA. | Baixa |
| 15 | Sem controle de versão. | A pasta se chama "visualizer (2) - cópia". | Baixa |

## 3. O que mudei e por quê

Três princípios guiaram as escolhas: preservar o que você já tinha afinado a olho, trocar valores absolutos por relativos e deixar tudo testável sem navegador.

### As decisões principais

1. **A análise saiu do laço de desenho e foi para a thread de áudio.** Um AudioWorklet mede o som a cada 11 ms com precisão de amostra. Não depende da taxa de quadros e continua com a aba em segundo plano: depois de 12 segundos fora, o relógio voltou na fase e na contagem certas.
2. **Tudo é relativo ao próprio set.** A referência é o nível dos trechos altos dos últimos 90 segundos. Energia 0,85 quer dizer "tão alto quanto os trechos altos deste set", em qualquer volume.
3. **Estrutura pelo kick.** Breakdown é o kick sair. Drop é o kick voltar com a mixagem cheia depois de pelo menos 8 batidas sem ele. O impacto cai exatamente no primeiro kick.
4. **Relógio de batidas de verdade.** Autocorrelação dos ataques para achar o andamento, um pente no tempo para achar a fase, e correção gradual para não pular por causa de um compasso estranho. Sem kick, o relógio segue rodando no andamento que tinha.
5. **A ideia do BeatAlignChecker, agora funcionando.** A contagem de frase recomeça em cada drop e em cada breakdown, e as cenas trocam em múltiplos de 8 batidas dessa contagem. O botão que ligava o Beat Align virou "marcar tempo forte", para quando você quiser ancorar à mão.
6. **Passo fixo de 60 por segundo.** Todas as constantes dos efeitos continuam valendo, e o resultado deixa de depender da taxa da tela.
7. **Tom musical estável, sem biblioteca.** Média de 30 segundos das notas presentes, comparada com perfis de tonalidade, com exigência de vantagem clara para trocar. A cor segue o círculo de quintas e trata relativo maior e menor como a mesma cor.
8. **Zero dependências.** Essentia e Magenta saíram. O app deixa de baixar 1 MB de terceiros e funciona sem rede.
9. **Captura feita para música.** Processamento de voz desligado, estéreo, e o navegador não pula mais para a guia capturada.

### O que você vai notar

- **O efeito de kick voltou.** Em trechos altos ele não aparecia. Agora dispara em cada kick.
- **Prism e Zap ganharam cor.** O Prism espalha matizes de arco-íris e o Zap pisca em ciano, amarelo e branco, como o código sempre pediu. É a mudança visual mais evidente. Com o Prism ligado, quase toda célula acesa muda de cor. Se o arco-íris destoar da paleta, o ajuste é a chance por célula em `renderPrism`, em `js/visuals/effects/Disruptive.js`.
- **O drop tem impacto.** Três ondas, Zap e Warp no primeiro kick, e a cena troca no mesmo instante.
- **Os acentos caem na batida.** Continuam frequentes em trechos altos, mas agora alinhados, e também disparam quando a música tem um acento de verdade.
- **O monitor mostra o BPM** no lugar do "D". Fica apagado enquanto o relógio não travou.
- **Parar o live volta à tela de espera,** e o autopilot desliga se foi o live que o ligou.
- **Duas opções novas nos ajustes,** ambas desligadas por padrão para o visual padrão continuar o mesmo: paletas por vibe, que antes só existiam atrás da opção de tom musical, e cor por tom.
- **A fonte é monoespaçada em qualquer sistema.** Antes só ficava assim onde Segoe UI e Roboto não existem, como no seu Mac.
- **Erros aparecem numa linha abaixo do botão,** em vez de `alert`, que interrompe a tela.

### Arquivos

Removidos, 16: `css/style.css`, `js/agents/Cell.js`, `js/agents/NetRunner.js`, `js/audio/AudioEngine.js`, `js/audio/beatEngine.js`, `js/audio/player.js`, `js/audio/realTimeAnalyzer.js`, `js/audio/smartAnalyzer.js`, `js/logic/aiBrain.js`, `js/logic/beatAlignChecker.js`, `js/logic/temp_autopilot.js`, `js/ui/Player.js`, `js/ui/UI.js`, `js/visuals/AutoPilot.js`, `js/visuals/FX.js`, `js/visuals/effects/Melodic.js`.

Criados: `js/audio/audioInput.js`, `js/audio/analysis.js`, `js/audio/worklets/feature-processor.js`, os seis módulos de `js/audio/dsp/`, a pasta `tools/bench/`, `package.json`, `README.md` e este documento.

Reescritos no lugar: `index.html`, `css/styles.css`, `js/main.js`, `js/state.js`, `js/logic/autopilot.js`, `js/ui/controls.js` e tudo em `js/visuals/`. As regras do autopilot e a matemática dos efeitos foram portadas, não reinventadas.

O mapa de quem faz o quê está no `README.md`.

## 4. Antes e depois

Mesmo set de teste, mesmo navegador, mesmas medidas. O set tem 128 BPM, breakdowns de 32 e 16 batidas e dois drops.

| Medida | Antes, master alto | Antes, 7 dB abaixo | Antes, 14 dB abaixo | Depois, nos mesmos três volumes e 40 dB abaixo |
|---|---|---|---|---|
| Batidas contadas por minuto | 176 | 174 | 121 | 127, com 128,0 no monitor |
| Distância típica da batida real | 113 ms | 116 ms | 140 ms | 14 ms |
| Drops reconhecidos no kick | 0 de 2 | 0 de 2 | 0 de 2 | 2 de 2 |
| Breakdown reconhecido, 1º e 2º | 0% e 0% | 0% e 0% | 28% e 0% | 91% e 81% |
| Camada de kick ativa nos drops | 0% | 0% | 0% | 36% |
| Trocas de tom num acorde fixo | 19 | 12 | 13 | 0 |

Notas sobre a tabela:

- No master alto o original disparou um impacto uma batida antes do primeiro drop, provavelmente pelo ruído de subida, outro na entrada do trecho principal, e perdeu o segundo drop.
- Os 9% e 19% que faltam no breakdown são as três batidas que o detector espera para ter certeza de que o kick saiu.
- A versão nova deu o mesmo resultado nos quatro volumes. Na bancada sem navegador a distância típica fica entre 2 e 6 ms.

Com música real, o relógio novo:

| Faixas | Resultado |
|---|---|
| 31 de 38 | andamento exato |
| 5 de 38 | metade ou dobro do andamento, com o pulso em cima da batida |
| 1 de 38 | o catálogo diz 130 e o detector acha 107 de forma estável |
| 1 de 38 | não travou, faixa de ritmo fraco |

Na maioria das faixas a trava vem 4,5 segundos depois de a música começar. Oito dessas faixas foram repetidas com o som 35 dB mais baixo e deram o mesmo andamento, os mesmos drops e a mesma estrutura.

## 5. O que não está verificado

- **Sinal real pela captura de guia.** É o item que mais importa. O ciclo de iniciar, parar, iniciar de novo e encerrar pelo navegador foi testado com o botão real. O que chega de áudio por esse caminho, não.
- **O visual com música de verdade.** Só vi capturas de tela do set sintético. A densidade dos efeitos mudou porque coisas que não disparavam passaram a disparar.
- **A calibração das vibes.** Os rótulos saíram plausíveis nas 38 faixas, com AGGRESSIVE aparecendo de 144 BPM para cima, mas não existe gabarito para isso. É uma primeira calibração.
- **Tela de 120 Hz.** O passo fixo foi desenhado para isso, mas o teste rodou a 60 Hz.
- **Outros navegadores e sistemas.** Tudo rodou no Chrome 154 num Mac.
- **Mudança de volume no meio do set.** Não medi. Pelo desenho, batida e estrutura se ajustam em segundos e a energia leva até um minuto e meio para se recalibrar.

## 6. Roteiro de teste

1. Na pasta do projeto, rode `python3 -m http.server 8080` e abra `http://localhost:8080` no Chrome.
2. Em outra guia, deixe um set tocando.
3. Clique em START LIVE MODE, escolha essa guia e ative o áudio da guia. Você deve continuar na guia do visualizador, com o botão em STOP LIVE.
4. Em uns cinco segundos o BPM aparece no monitor e a luz verde pisca na batida. Confira o BPM com o da faixa.
5. Espere um breakdown. Cerca de três batidas depois de o kick sair, CTX deve mostrar BREAK e a cena deve esvaziar. No drop, DROP e o impacto.
6. Pare o live, baixe bastante o volume do player e inicie de novo. O comportamento deve ser o mesmo.
7. Clique em STOP LIVE. A tela de espera volta, sem erro, e a barra de compartilhamento do Chrome some.
8. Rode `node tools/bench/run.mjs`. Deve terminar em "all checks passed".

Se o passo 4 falhar, abra o console do navegador e me mande o que aparecer. Esse é o caminho que eu não pude exercitar.

## 7. Pendências e recomendações

| Prioridade | Item | Por quê |
|---|---|---|
| Crítica | Fazer o roteiro da seção 6 com um set real. | É a única parte do caminho que ninguém testou. |
| Alta | Pôr o projeto em git, com um commit do original e outro desta versão. | Você passa a enxergar cada mudança e a pasta "cópia" deixa de ser o controle de versão. Não fiz porque commit você não pediu. |
| Alta | Ajustar a olho, com música, a densidade dos efeitos e as vibes. | Os pontos de ajuste estão listados no README. |
| Média | Decidir o idioma. | Os rótulos estão em inglês e os avisos em português, como já era. Mantive. |
| Média | Entrada por dispositivo de áudio. | Você tem o BlackHole instalado e o original já teve essa opção. O ponto de encaixe existe: `AudioInput.connectSource`. |
| Média | Ajuste de atraso do visual. | Com caixa Bluetooth o som chega atrasado e a imagem parece adiantada. |
| Baixa | Detector de clap. | Num trecho só com kick ele pode confundir o estalo do kick com um clap. |
| Baixa | Baixo tão forte quanto o kick. | A nota de baixo conta como batida grave e também gera uma onda, menor quando cai fora do tempo. Aconteceu no meu set sintético, que é comprimido ao extremo. |
| Baixa | Compassos fora de 4/4. | O relógio assume 4/4. |
| Baixa | Meta tags de compartilhamento, se for peça de portfólio. | Hoje só há título e descrição. |

## 8. Notas sobre esta sessão

- Para conseguir trabalhar com o Mac em repouso usei o `caffeinate`, que segura o repouso só enquanto roda. Encerrei ao terminar e não alterei nenhuma configuração.
- As faixas de teste foram baixadas para uma pasta temporária fora do projeto e apagadas no fim. Nada foi instalado na máquina.
- A tag do Analytics continua no `index.html` como estava. No favicon só corrigi o tipo declarado, que dizia ícone para um arquivo PNG. Nos testes usei uma cópia sem os dois, para não gerar visitas falsas.
