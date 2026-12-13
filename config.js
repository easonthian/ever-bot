// 网络和合约地址。active = 现在用哪条链（97 = BSC 测试网，56 = BSC 主网）。
// 上主网时：把 56 里的 a.ever ... a.pair 填上部署脚本打印的地址，startBlock 填部署区块号，再把 active 改成 56。
window.EVER_CONFIG = {
  active: 97,
  networks: {
    97: {
      name: 'BSC Testnet', chainIdHex: '0x61',
      rpc: 'https://bsc-testnet-rpc.publicnode.com',
      explorer: 'https://testnet.bscscan.com',
      currency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
      startBlock: 148003294,
      buyAdj: 0.85,   // 买入路径上 VAULT / EVER 税的预估折扣（只用来算最低到手）
      sellAdj: 0.85,  // 卖出
      removeAdj: 0.65, // 撤 LP
      a: {
        ever: '0x454BD089052d703bce493146488D6C8111FEABd1',
        pair: '0xED531eBA2F7448A438089B095585b0bD0e36944d',
        guard: '0xFCFE4cc2091CA30Fe739E9cede49Ba7B92822da2',
        ledger: '0x36923e160FEA4DD9e28c503d1bA921b67da2fDb7',
        dist: '0x1ac52F7C7a6c644f0Eb047E00A5d78f676D94253',
        factory: '0xBD45ce89Ea61A0E78c2A3ba899AE6042C5C8F5e9',
        bonus: '0x68e343C6B7EF197B9F5B14D9c18B84E7F773A760',
        entry: '0x15f710DB574E42681A3FB54E984b7ef5e969790B',
        lpm: '0x399D492c7602f4F672bFCdffd7333BB2924f1A8D',
        nodes: '0x6542f2ABEEc7DF3847999cE3Dd0FC29C61C9538C',
        usdt: '0xE9E8c0bD28Fd9286194aDB6eB94171F5ffc582A5',
        vault: '0x202Ad3Ad70Cf93630295803061a98aFac3a6c5b2',
        wbnb: '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd',
        router: '0xD99D1c33F9fC3444f8101754aBC46c52416550D1',
      },
    },
    56: {
      name: 'BNB Smart Chain', chainIdHex: '0x38',
      rpc: 'https://bsc-dataseed.binance.org',
      explorer: 'https://bscscan.com',
      currency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
      startBlock: 0,
      buyAdj: 0.88, sellAdj: 0.88, removeAdj: 0.75,
      a: {
        ever: '', pair: '', guard: '', ledger: '', dist: '', factory: '', bonus: '', entry: '', lpm: '', nodes: '',
        usdt: '0x55d398326f99059fF775485246999027B3197955',
        vault: '0xDC5Dfd5Ca7FA66a29e1EBECDA410566BcAA07777',
        wbnb: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
        router: '0x10ED43C718714eb63d5aA57B78B54704E256024E',
      },
    },
  },
};
