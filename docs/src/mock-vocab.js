// Sample notebook for the README screenshot of review.html.
const H = 3600e3, D = 86400e3, N = Date.now();
const base = { target: "tr", url: "https://www.youtube.com/watch?v=aircAruvnKk", title: "But what is a neural network? | Deep learning chapter 1", ease: 2.5, lapses: 0 };
window.MOCK_VOCAB = [
  { ...base, id: "a", term: "grayscale", meaning: "gri tonlamalı", note: "Her pikselin yalnızca parlaklık değeri taşıdığı, renksiz görüntü biçimi. Burada 0 siyah, 1 beyaz demek.",
    src: "Each one of these holds a number that represents the grayscale value of the corresponding pixel.",
    tr: "Bunların her biri, karşılık gelen pikselin gri tonlamalı değerini temsil eden bir sayıyı tutar.", t: 194.7, due: N - H, ivl: 0, reps: 0, added: N - 2 * D },
  { ...base, id: "b", term: "activation", meaning: "aktivasyon", note: "Bir nöronun o anki çıktı değeri.", src: "This number inside the neuron is called its activation.",
    tr: "Nöronun içindeki bu sayıya aktivasyonu denir.", t: 212, due: N - 2 * H, ivl: 1, reps: 1, added: N - 3 * D },
  { ...base, id: "c", term: "weights", meaning: "ağırlıklar", note: "", src: "Assign a weight to each one of the connections.", tr: "Bağlantıların her birine bir ağırlık atayın.", t: 600, due: N + 3 * D, ivl: 3, reps: 2, added: N - 5 * D },
  { ...base, id: "d", term: "sigmoid", meaning: "sigmoid (lojistik) fonksiyon", note: "", src: "A common function that does this is called the sigmoid function.", tr: "Bunu yapan yaygın bir fonksiyona sigmoid fonksiyonu denir.", t: 760, due: N + 8 * D, ivl: 8, reps: 3, added: N - 9 * D },
  { ...base, id: "e", term: "bias", meaning: "sapma (bias)", note: "", src: "This additional number is called the bias.", tr: "Bu ek sayıya sapma denir.", t: 820, due: N + 12 * H, ivl: 1, reps: 1, added: N - D },
];
