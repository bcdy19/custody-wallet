import { sdnEvmAddresses } from './sanctions.js';

it('picks the EVM addresses out of SDN remarks', () => {
  const row =
    '36000,"EXAMPLE, Person","individual","CYBER2",-0- ,"Digital Currency Address - XBT 1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2; ' +
    'Digital Currency Address - ETH 0x8576aCC5C05D6Ce88f4e49bf65BdF0C62F91353C; ' +
    'Digital Currency Address - USDT 0x8576acc5c05d6ce88f4e49bf65bdf0c62f91353c; ' +
    'Digital Currency Address - ARB 0x1da5821544e25c636c1417ba96ade4cf6d2f9b5a."';
  expect(sdnEvmAddresses(row)).toEqual([
    '0x8576acc5c05d6ce88f4e49bf65bdf0c62f91353c',
    '0x1da5821544e25c636c1417ba96ade4cf6d2f9b5a',
  ]);
});
