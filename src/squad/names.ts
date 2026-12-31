import { digest } from "../policies/files.js";

// A project where nobody chose shows a draw of these lists, calculated again at
// each reading. Changing, adding or removing a name would rename its people.
const people =
  "Nina Caio Ruby Theo Lia Otto Maya Davi Ivy Enzo Clara Noah Bia Hugo Zoe Ravi Luna Max Iris Tito Amy Joel Dora Finn Elisa Milo Cora Igor Lola Seth Nara Owen Rosa Luca Jade Vito Alma Eric Flora Leo Tess Raul Mila Dean Yara Gael June Ciro".split(
    " ",
  );
const squads =
  "Aurora,Atlas,Maré,Falcon,Cometa,Compass,Horizonte,Lighthouse,Órbita,Summit,Raiz,Beacon,Trilha,Harbor,Vento Norte,Northwind,Farol,Ember,Âncora,Meridian,Granito,Voyager,Correnteza,Keystone,Faísca,Evergreen,Mirante,Polaris,Travessia,Redwood,Bússola,Daybreak".split(
    ",",
  );
const shuffled = (list: string[], seed: string) =>
  list
    .map((name) => ({ name, at: digest(seed + "\n" + name) }))
    .sort((a, b) => (a.at < b.at ? -1 : 1))
    .map(({ name }) => name);

// The same seed always gives the same names.
export const draw = (seed: string) => ({
  name: shuffled(squads, seed)[0],
  people: shuffled(people, seed),
});
