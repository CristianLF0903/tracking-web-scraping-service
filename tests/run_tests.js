import { test as testAldia } from './test_aldia.js';
import { testExxe } from './test_exxe.js';
import { testInterrapidisimo } from './test_interrapidisimo.js';
import { test as testCoordinadora } from './test_coordinadora.js';
import { testBatch } from './test_batch.js';

async function runAllTests() {
    console.log('=== Running all tests ===\n');

    try {
        console.log('--- Running Batch Tests ---');
        await testBatch();
        console.log('✔ Batch Tests Completed\n');
    } catch (error) {
        console.error('✘ Batch Tests Failed:', error);
    }

    try {
        console.log('--- Running Aldia Tests ---');
        await testAldia();
        console.log('✔ Aldia Tests Completed\n');
    } catch (error) {
        console.error('✘ Aldia Tests Failed:', error);
    }

    try {
        console.log('--- Running Exxe Tests ---');
        await testExxe();
        console.log('✔ Exxe Tests Completed\n');
    } catch (error) {
        console.error('✘ Exxe Tests Failed:', error);
    }

    try {
        console.log('--- Running Interrapidisimo Tests ---');
        await testInterrapidisimo();
        console.log('✔ Interrapidisimo Tests Completed\n');
    } catch (error) {
        console.error('✘ Interrapidisimo Tests Failed:', error);
    }

    try {
        console.log('--- Running Coordinadora Tests ---');
        await testCoordinadora();
        console.log('✔ Coordinadora Tests Completed\n');
    } catch (error) {
        console.error('✘ Coordinadora Tests Failed:', error);
    }

    console.log('=== All tests finished ===');
}

runAllTests();

