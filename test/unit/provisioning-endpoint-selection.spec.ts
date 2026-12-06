import { selectProvisioningDataEndpoint } from '../../src/modules/provisioning/provisioning.service';

describe('provisioning data endpoint selection', () => {
  it('selects the advertised gRPC endpoint and Rust TLS mode when both endpoints exist', () => {
    expect(selectProvisioningDataEndpoint({
      http_endpoint: 'https://db.example.test',
      grpc_endpoint: 'db.example.test:27019',
      tls_mode: 'Tls',
    })).toEqual({
      transport: 'grpc',
      endpoint: 'db.example.test:27019',
      tls: true,
    });
  });

  it('uses HTTPS HTTP transport only when Rust does not advertise gRPC', () => {
    expect(selectProvisioningDataEndpoint({
      http_endpoint: 'https://db.example.test',
      tls_mode: 'disabled',
    })).toEqual({
      transport: 'http',
      endpoint: 'https://db.example.test',
      tls: false,
    });
  });

  it('fails closed when no supported data endpoint is present', () => {
    expect(() => selectProvisioningDataEndpoint({})).toThrow(
      'Provisioning response did not include a supported HTTP or gRPC endpoint.',
    );
  });
});
