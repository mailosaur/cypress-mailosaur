// The support file is bundled apart from this spec, so register the commands
// again from this bundle: they then share the timer module stubbed below.
import '../../../dist/index';
import { timer } from '../../../dist/poll';

interface FakeResponse {
  status: number;
  delay?: string;
  body: unknown;
}

// The plugin registers mailosaurSetApiKey but doesn't declare its type.
type CyWithSetApiKey = typeof cy & {
  mailosaurSetApiKey(apiKey: string): void;
};

const MAX_REQUESTS = 20;

const isSearchTimeout = (message: string) =>
  message.startsWith('No matching messages found in time');
const isPreviewTimeout = (message: string) =>
  message ===
  'An email preview was not generated in time. The email client may not be available, ' +
    'or the preview ID [preview-id] may be incorrect.';

const matchBody = { items: [{ id: 'message-id', subject: 'Match' }] };
const emptyBody = { items: [] };
const imageBytes = '\x89PNG\r\n\x1a\n';

const empty = (delay?: string): FakeResponse => ({
  status: 200,
  delay,
  body: emptyBody,
});
const match = (delay?: string): FakeResponse => ({
  status: 200,
  delay,
  body: matchBody,
});
const pending = (delay?: string): FakeResponse => ({
  status: 202,
  delay,
  body: '',
});
const ready = (delay?: string): FakeResponse => ({
  status: 200,
  delay,
  body: imageBytes,
});
const repeat = (response: FakeResponse, count: number): FakeResponse[] =>
  Array.from({ length: count }, () => response);

// Fails a timeout test whose command returned a result instead.
const expectNoResult = (result: unknown) => {
  throw new Error(`Expected a timeout error, got ${JSON.stringify(result)}`);
};

// Rethrows any other error, such as the request cap's, so the test reports it
// rather than a mismatch in the assertions.
const onTimeoutError = (
  isTimeout: (message: string) => boolean,
  assertions: () => void
) => {
  cy.on('fail', error => {
    if (!isTimeout(error.message)) {
      throw error;
    }
    assertions();
  });
};

describe('Mailosaur polling', () => {
  let now: number;
  let waits: number[];
  let requests: number;

  const fakeApi = (responses: FakeResponse[]) => {
    cy.stub(Cypress, 'backend')
      .callThrough()
      .withArgs('http:request')
      .callsFake(() => {
        requests += 1;

        if (requests > MAX_REQUESTS) {
          // Thrown outside the polling chain so that Cypress fails the test at
          // once; the promise never settles, so the loop stops here.
          setTimeout(() => {
            throw new Error(
              `The fake API received more than ${MAX_REQUESTS} requests`
            );
          });
          return new Cypress.Promise(() => undefined);
        }

        const response = responses[Math.min(requests, responses.length) - 1];

        return Cypress.Promise.resolve({
          isOkStatusCode: true,
          status: response.status,
          headers:
            response.delay === undefined
              ? {}
              : { 'x-ms-delay': response.delay },
          body: response.body,
        });
      });
  };

  const search = (timeout = 60000, errorOnTimeout?: boolean) =>
    cy.mailosaurSearchMessages('server-id', {}, { timeout, errorOnTimeout });

  beforeEach(() => {
    now = 0;
    waits = [];
    requests = 0;

    cy.stub(timer, 'now').callsFake(() => now);
    cy.stub(timer, 'sleep').callsFake((ms: number, callback: () => void) => {
      waits.push(ms);
      now += ms;
      callback();
    });

    (cy as CyWithSetApiKey).mailosaurSetApiKey('offline');
  });

  describe('search', () => {
    it('search waits 1000 ms when there is no delay header', () => {
      fakeApi([empty(), match()]);

      search().then(result => {
        expect(waits).to.deep.equal([1000]);
        expect(requests).to.equal(2);
        expect(result).to.deep.equal(matchBody);
      });
    });

    it('search waits a sub-second delay as given', () => {
      fakeApi([empty('500'), match('500')]);

      search().then(result => {
        expect(waits).to.deep.equal([500]);
        expect(requests).to.equal(2);
        expect(result).to.deep.equal(matchBody);
      });
    });

    it('search waits a delay over one second as given', () => {
      fakeApi([empty('1500'), match('1500')]);

      search().then(result => {
        expect(waits).to.deep.equal([1500]);
        expect(requests).to.equal(2);
        expect(result).to.deep.equal(matchBody);
      });
    });

    it('search uses each listed delay in turn, then repeats the last', () => {
      fakeApi([...repeat(empty('1000,2000,3000'), 4), match('1000,2000,3000')]);

      search().then(result => {
        expect(waits).to.deep.equal([1000, 2000, 3000, 3000]);
        expect(requests).to.equal(5);
        expect(result).to.deep.equal(matchBody);
      });
    });

    it('search stops before a wait that would pass the timeout', () => {
      fakeApi([empty('1000,2000,3000')]);

      search(5000, false).then(result => {
        expect(waits).to.deep.equal([1000, 2000]);
        expect(requests).to.equal(3);
        expect(result).to.deep.equal(emptyBody);
      });
    });

    it('search throws a timeout error when nothing matches in time', () => {
      fakeApi([empty('1000,2000,3000')]);

      onTimeoutError(isSearchTimeout, () => {
        expect(waits).to.deep.equal([1000, 2000]);
        expect(requests).to.equal(3);
      });

      search(5000).then(expectNoResult);
    });

    it('search treats a delay that is not a number as 1000 ms', () => {
      fakeApi([
        ...repeat(empty('abc,,+500,-500,1500'), 5),
        match('abc,,+500,-500,1500'),
      ]);

      search().then(result => {
        expect(waits).to.deep.equal([1000, 1000, 1000, 1000, 1500]);
        expect(requests).to.equal(6);
        expect(result).to.deep.equal(matchBody);
      });
    });

    it('search still waits when the wait ends exactly at the timeout', () => {
      fakeApi([empty('1000,2000,3000')]);

      search(6000, false).then(result => {
        expect(waits).to.deep.equal([1000, 2000, 3000]);
        expect(requests).to.equal(4);
        expect(result).to.deep.equal(emptyBody);
      });
    });

    it('search measures elapsed time in milliseconds', () => {
      fakeApi([empty('700,1500')]);

      search(2000, false).then(result => {
        expect(waits).to.deep.equal([700]);
        expect(requests).to.equal(2);
        expect(result).to.deep.equal(emptyBody);
      });
    });

    it('search reads the delay from the latest response', () => {
      fakeApi([empty('500'), empty('1500'), match()]);

      search().then(result => {
        expect(waits).to.deep.equal([500, 1500]);
        expect(requests).to.equal(3);
        expect(result).to.deep.equal(matchBody);
      });
    });
  });

  describe('preview', () => {
    const download = () => cy.mailosaurDownloadPreview('preview-id');

    it('preview waits 1000 ms when there is no delay header', () => {
      fakeApi([pending(), ready()]);

      download().then(file => {
        expect(waits).to.deep.equal([1000]);
        expect(requests).to.equal(2);
        expect(file).to.equal(imageBytes);
      });
    });

    it('preview waits a sub-second delay as given', () => {
      fakeApi([pending('500'), ready('500')]);

      download().then(file => {
        expect(waits).to.deep.equal([500]);
        expect(requests).to.equal(2);
        expect(file).to.equal(imageBytes);
      });
    });

    it('preview waits a delay over one second as given', () => {
      fakeApi([pending('1500'), ready('1500')]);

      download().then(file => {
        expect(waits).to.deep.equal([1500]);
        expect(requests).to.equal(2);
        expect(file).to.equal(imageBytes);
      });
    });

    it('preview uses each listed delay in turn, then repeats the last', () => {
      fakeApi([
        ...repeat(pending('1000,2000,3000'), 4),
        ready('1000,2000,3000'),
      ]);

      download().then(file => {
        expect(waits).to.deep.equal([1000, 2000, 3000, 3000]);
        expect(requests).to.equal(5);
        expect(file).to.equal(imageBytes);
      });
    });

    it('preview treats a delay that is not a number as 1000 ms', () => {
      fakeApi([
        ...repeat(pending('abc,,+500,-500,1500'), 5),
        ready('abc,,+500,-500,1500'),
      ]);

      download().then(file => {
        expect(waits).to.deep.equal([1000, 1000, 1000, 1000, 1500]);
        expect(requests).to.equal(6);
        expect(file).to.equal(imageBytes);
      });
    });

    it('preview throws a timeout error when the preview is not ready in time', () => {
      fakeApi([pending('60000')]);

      onTimeoutError(isPreviewTimeout, () => {
        expect(waits).to.deep.equal([60000, 60000]);
        expect(requests).to.equal(3);
      });

      download().then(expectNoResult);
    });

    it('preview measures elapsed time in milliseconds', () => {
      fakeApi([pending('60700,59500')]);

      onTimeoutError(isPreviewTimeout, () => {
        expect(waits).to.deep.equal([60700]);
        expect(requests).to.equal(2);
      });

      download().then(expectNoResult);
    });

    it('preview reads the delay from the latest response', () => {
      fakeApi([pending('500'), pending('1500'), ready()]);

      download().then(file => {
        expect(waits).to.deep.equal([500, 1500]);
        expect(requests).to.equal(3);
        expect(file).to.equal(imageBytes);
      });
    });
  });
});
