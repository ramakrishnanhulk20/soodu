/**
 * Every wallet the team has played a hunt or bought an island book from. The site counts a hunt as an outside hunt
 * only when its player is not on this list, so the number it shows can be checked against the chain by anyone.
 */
export const TEAM_WALLETS: readonly `0x${string}`[] = [
  // Hunt 1, the first hunt sent through sponsored transactions.
  "0x7E9527fE38aC6F702d50bc4c13A4cf62C20afC26",
  // Hunts 2, 3, 24 and 26, played by the prove-it script.
  "0x187Fd7bF90833d865A8833944b84Fa96dC808858",
  // Hunts 4 to 8, 16, 25 and 27 to 29, the attack scripts' wallet.
  "0x8eD8a5851badfB87EB26C3B2d2C56Ac486306cF6",
  // Hunts 9 to 15, the four seed wallets.
  "0xc8BB66d7bAD25899161C2a0Df3aAB8715719ec0e",
  "0xca058F69D6B2854fDca67A807FF74Ac0C03061F3",
  "0x21150Fb2cA7ad9BEE143d905325689709EeeeDD5",
  "0x4bFA0D78E153b0e11719d8FaC67519dE7DC7dA19",
  // Hunts 17 to 23, guest wallets made while testing the site in a browser.
  "0xf27f9304ae9c23b11cC202Bd6b059FC33681E4d3",
  "0xF6B6aFA2ea25CEfB7a1516162D31dE5dbca21340",
  "0xc4d8A0A06d32494603455FB4e507ac781Eb3d7E2",
  "0xe9c75D7692395F5d5eF05464490D3B1176BBA712",
  "0x84c861DC99c6Bc4b366e10C90C1180410F1FCE02",
  "0xBB4A503bD14C8143f37B5B2C31a49368782Ad77A",
  "0x6C9B61633E7b1445861361aD7Cb86461cE7C6e18",
  // Island books 7 and 8, a guest wallet made while testing the island in a browser.
  "0x4072E94E66F263EB3BD03f7772bE7E7bE0ca321A",
  // Hunt 30, a guest wallet made while recording the demo video on the live site.
  "0x1deEB2e3eBc2D289eeAb909d5FF5E446dd5519Ec",
  // Hunt 31 and island book 10, the guest wallet the demo video was recorded with.
  "0x1cc3D3f29C6ECFc55FaB6AbC62f110Ba6bc49626",
];
